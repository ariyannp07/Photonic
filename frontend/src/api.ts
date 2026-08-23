/** Thin client for the Photonic API. Every call surfaces a readable message on
 *  failure so the UI can show the real reason instead of "something broke". */

import type { ChatResult, Edit, ImageSummary, PhotoFlag, ProxyImage, Recipe } from "./types";

export class ApiError extends Error {}

async function failure(response: Response, fallback: string): Promise<ApiError> {
  try {
    const body = await response.json();
    const detail = body?.detail;
    if (typeof detail === "string") return new ApiError(detail);
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0];
      return new ApiError(`${first?.loc?.join(".") ?? "field"}: ${first?.msg ?? fallback}`);
    }
  } catch {
    // Body was not JSON; fall through to the generic message.
  }
  return new ApiError(`${fallback} (HTTP ${response.status})`);
}

async function getJSON<T>(url: string, fallback: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw await failure(response, fallback);
  return (await response.json()) as T;
}

export interface AppConfig {
  folder: string;
  count: number;
  tileSize: number;
  tileHalo: number;
  /** Continuous export was requested at launch (--auto-export). */
  autoExport?: boolean;
  /** Where finished JPEGs are written, for display. */
  exportRoot?: string;
}

export const api = {
  config: () => getJSON<AppConfig>("/api/config", "could not read configuration"),

  images: () => getJSON<ImageSummary[]>("/api/images", "could not list images"),

  refresh: async (): Promise<ImageSummary[]> => {
    const response = await fetch("/api/refresh", { method: "POST" });
    if (!response.ok) throw await failure(response, "could not rescan the folder");
    return (await response.json()) as ImageSummary[];
  },

  thumbUrl: (id: string) => `/api/thumb/${encodeURIComponent(id)}`,

  soocUrl: (id: string) => `/api/sooc/${encodeURIComponent(id)}`,

  /** Linear float16 RGBA pixels, ready to hand straight to a GL texture. */
  proxy: async (id: string, source: "raw" | "jpeg" = "raw"): Promise<ProxyImage> => {
    const response = await fetch(`/api/proxy/${encodeURIComponent(id)}?source=${source}`);
    if (!response.ok) throw await failure(response, "could not decode this image");

    const width = Number(response.headers.get("X-Width"));
    const height = Number(response.headers.get("X-Height"));
    if (!width || !height) throw new ApiError("image dimensions missing from response");

    const buffer = await response.arrayBuffer();
    return { width, height, pixels: new Uint16Array(buffer) };
  },

  /** Warm the server's decode cache. Fire-and-forget; failure is not worth
   *  surfacing because the image will simply decode on demand instead. */
  prefetch: (id: string): void => {
    void fetch(`/api/prefetch/${encodeURIComponent(id)}`, { method: "POST" }).catch(() => {});
  },

  /** Tell the server which photos are on screen so it decodes those first. */
  prioritise: (ids: string[]): void => {
    if (ids.length === 0) return;
    void fetch("/api/warm/prioritise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }).catch(() => {});
  },

  warmStatus: () =>
    getJSON<{
      total: number;
      ready: number;
      remaining: number;
      running: boolean;
      cacheFiles: number;
      cacheBytes: number;
    }>("/api/warm", "could not read cache status"),

  /** Full-resolution dimensions, read from the RAW header rather than a decode. */
  dimensions: (id: string) =>
    getJSON<{ width: number; height: number; megapixels: number }>(
      `/api/dimensions/${encodeURIComponent(id)}`,
      "could not read image dimensions",
    ),

  edit: (id: string) => getJSON<Edit>(`/api/edit/${encodeURIComponent(id)}`, "could not load edit"),

  saveEdit: async (id: string, edit: Edit): Promise<void> => {
    const response = await fetch(`/api/edit/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(edit),
    });
    if (!response.ok) throw await failure(response, "could not save edit");
  },

  resetEdit: async (id: string): Promise<void> => {
    const response = await fetch(`/api/edit/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) throw await failure(response, "could not reset edit");
  },

  setRating: async (
    id: string,
    change: { rating?: number; flag?: PhotoFlag },
  ): Promise<{ rating: number; flag: PhotoFlag }> => {
    const response = await fetch(`/api/rating/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    });
    if (!response.ok) throw await failure(response, "could not save the rating");
    return await response.json();
  },

  notes: async (id: string): Promise<string> => {
    const body = await getJSON<{ notes: string }>(
      `/api/notes/${encodeURIComponent(id)}`,
      "could not load notes",
    );
    return body.notes;
  },

  saveNotes: async (id: string, notes: string): Promise<void> => {
    const response = await fetch(`/api/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes }),
    });
    if (!response.ok) throw await failure(response, "could not save notes");
  },

  recipes: () => getJSON<Recipe[]>("/api/recipes", "could not load recipes"),

  saveRecipe: async (recipe: Recipe): Promise<void> => {
    const response = await fetch("/api/recipes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(recipe),
    });
    if (!response.ok) throw await failure(response, "could not save recipe");
  },

  deleteRecipe: async (id: string): Promise<void> => {
    const response = await fetch(`/api/recipes/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) throw await failure(response, "could not delete recipe");
  },

  copyLook: async (
    sourceId: string,
    targetIds: string[],
    matchExposure: boolean,
  ): Promise<{ applied: string[]; failed: { id: string; error: string }[] }> => {
    const response = await fetch("/api/copy-look", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_id: sourceId,
        target_ids: targetIds,
        match_exposure: matchExposure,
      }),
    });
    if (!response.ok) throw await failure(response, "could not copy the look");
    return await response.json();
  },

  chat: async (id: string, request: string, edit: Edit, preview: Blob): Promise<ChatResult> => {
    const form = new FormData();
    form.append("request", request);
    form.append("edit_json", JSON.stringify(edit));
    form.append("preview", preview, "preview.png");

    const response = await fetch(`/api/chat/${encodeURIComponent(id)}`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw await failure(response, "the assistant could not be reached");
    return (await response.json()) as ChatResult;
  },

  fullresInfo: (id: string, source: "raw" | "jpeg" = "raw") =>
    getJSON<{
      width: number;
      height: number;
      tileSize: number;
      halo: number;
      cols: number;
      rows: number;
    }>(`/api/fullres/${encodeURIComponent(id)}/info?source=${source}`, "could not decode at full size"),

  fullresTile: async (
    id: string,
    col: number,
    row: number,
    source: "raw" | "jpeg" = "raw",
  ): Promise<{
    pixels: Uint16Array;
    width: number;
    height: number;
    coreX: number;
    coreY: number;
    coreW: number;
    coreH: number;
  }> => {
    const response = await fetch(
      `/api/fullres/${encodeURIComponent(id)}/tile?col=${col}&row=${row}&source=${source}`,
    );
    if (!response.ok) throw await failure(response, "could not read image tile");

    const header = (name: string) => Number(response.headers.get(name));
    const buffer = await response.arrayBuffer();
    return {
      pixels: new Uint16Array(buffer),
      width: header("X-Width"),
      height: header("X-Height"),
      coreX: header("X-Core-X"),
      coreY: header("X-Core-Y"),
      coreW: header("X-Core-W"),
      coreH: header("X-Core-H"),
    };
  },

  /** Image ids that already have a file under `destination`, with mtimes.
   *  Lets the continuous exporter resume instead of re-rendering a shoot. */
  listExports: async (destination = ""): Promise<Record<string, number>> => {
    const response = await fetch(
      `/api/exports?destination=${encodeURIComponent(destination)}`,
    );
    if (!response.ok) throw await failure(response, "could not list existing exports");
    const body = (await response.json()) as { exported: Record<string, number> };
    return body.exported ?? {};
  },

  export: async (
    id: string,
    jpeg: Blob,
    overwrite: boolean,
    destination = "",
  ): Promise<{ path: string }> => {
    const form = new FormData();
    form.append("jpeg", jpeg, `${id}.jpg`);
    form.append("overwrite", String(overwrite));
    form.append("destination", destination);

    const response = await fetch(`/api/export/${encodeURIComponent(id)}`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw await failure(response, "could not write the exported file");
    return await response.json();
  },
};
