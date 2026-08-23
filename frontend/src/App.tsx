/** Photonic — the application shell.
 *
 * Owns the renderer, the edit history and autosave. Panels below stay pure:
 * they receive an edit and hand back a new one.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type AppConfig } from "./api";
import { chatSuggestions } from "./chatSuggestions";
import { analyseTone, readTone } from "./photoTone";
import { ChatBox } from "./components/ChatBox";
import {
  applyFilter,
  Filmstrip,
  FILTERS,
  type FilmstripFilter,
} from "./components/Filmstrip";
import { ExportPanel, ratingFolder, type BatchProgress } from "./components/ExportPanel";
import {
  initialAutoExport,
  markDone,
  markFailed,
  markStale,
  mayStart,
  nextExport,
  pendingExports,
  type AutoExportState,
} from "./state/autoExport";
import { StarRating } from "./components/StarRating";
import { MaskPanel } from "./components/MaskPanel";
import { RecipeStrip } from "./components/RecipeStrip";
import { SliderPanel } from "./components/SliderPanel";
import { Viewer } from "./components/Viewer";
import { CropPanel } from "./components/CropPanel";
import {
  ASPECT_PRESETS,
  cropOutputSize,
  drawCropped,
  isFullFrame,
  previewFraming,
  rotateCrop,
  rotatedAspect,
  constrainCrop,
  type AspectPresetId,
} from "./gl/crop";
import { exportFullResolution } from "./gl/exportTiled";
import { Renderer } from "./gl/renderer";
import { adoptCameraJpeg, isEdited, neutralEdit } from "./state/defaults";
import {
  canRedo,
  canUndo,
  initHistory,
  push,
  pushDiscrete,
  redo,
  undo,
  type HistoryState,
} from "./state/history";
import type { Edit, ImageSummary, PhotoFlag, ProxyImage, Recipe } from "./types";

const AUTOSAVE_DELAY_MS = 700;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const frameRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  /** Which photo the in-memory edit belongs to, so a late autosave cannot
   *  write it onto whichever photo is open by the time the timer fires. */
  const editOwnerRef = useRef<string | null>(null);
  /** Which original the proxy on screen was decoded from, so switching to the
   *  camera JPEG and back reloads exactly once each way. */
  const proxySourceRef = useRef<"raw" | "jpeg">("raw");

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [images, setImages] = useState<ImageSummary[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [proxy, setProxy] = useState<ProxyImage | null>(null);
  // True sensor dimensions, so the crop panel reports the resolution you will
  // actually get rather than the proxy's.
  const [fullResSize, setFullResSize] = useState<{ width: number; height: number } | null>(null);
  const [history, setHistory] = useState<HistoryState>(() => initHistory(neutralEdit()));
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [showMaskOverlay, setShowMaskOverlay] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [aspectPreset, setAspectPreset] = useState<AspectPresetId>("free");
  const [showOriginal, setShowOriginal] = useState(false);
  const [compareMode, setCompareMode] = useState<"none" | "sooc">("none");
  const [zoom, setZoom] = useState(1);
  // Distinct from `busy`: only an image decode should hide the canvas behind a
  // placeholder. An export runs for half a minute and must leave the photo
  // you are looking at on screen.
  const [loadingImage, setLoadingImage] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilmstripFilter>("all");
  const [batch, setBatch] = useState<BatchProgress | null>(null);
  const [failures, setFailures] = useState<{ id: string; error: string }[]>([]);
  const [warm, setWarm] = useState<{ total: number; ready: number; running: boolean } | null>(null);
  const [notes, setNotes] = useState("");
  const cancelBatchRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // Continuous export: photos are rendered as they are marked, not at the end.
  const [autoExport, setAutoExport] = useState(false);
  const [autoDestination, setAutoDestination] = useState("Exported");
  const [autoState, setAutoState] = useState<AutoExportState>(() => initialAutoExport());
  // When the sliders last moved. An export only starts once this has gone
  // quiet, so the work you are doing always wins over the work happening for
  // you. A ref rather than state: it changes on every frame of a drag.
  const lastEditRef = useRef(0);
  const autoBusyRef = useRef(false);

  const edit = history.present;
  const currentImage = useMemo(
    () => images.find((image) => image.id === currentId) ?? null,
    [images, currentId],
  );

  // ---------------------------------------------------------------- bootstrap

  useEffect(() => {
    const load = async () => {
      try {
        const [loadedConfig, loadedImages, loadedRecipes] = await Promise.all([
          api.config(),
          api.images(),
          api.recipes(),
        ]);
        setConfig(loadedConfig);
        if (loadedConfig.autoExport) setAutoExport(true);
        setImages(loadedImages);
        setRecipes(loadedRecipes);
        if (loadedImages.length > 0) setCurrentId(loadedImages[0]!.id);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "could not reach the Photonic server");
      }
    };
    void load();
  }, []);

  // ------------------------------------------------------------ image loading

  useEffect(() => {
    if (!currentId) return;
    let cancelled = false;

    const load = async () => {
      setLoadingImage(true);
      setError(null);
      // Everything below describes one photograph, so none of it should carry
      // over to the next one.
      setSelectedMaskId(null);
      setShowMaskOverlay(false);
      setCropMode(false);
      setAspectPreset("free");
      setNotes("");
      try {
        // The edit comes first because it says which original this photo is
        // built on. Decoding the RAW when the edit asks for the camera JPEG
        // would put a different photograph on screen than the export writes.
        // It is a few milliseconds of JSON ahead of a 15MB read.
        const loadedEdit = await api.edit(currentId);
        if (cancelled) return;

        const [loadedProxy, size, loadedNotes] = await Promise.all([
          api.proxy(currentId, loadedEdit.source),
          api.dimensions(currentId).catch(() => null),
          api.notes(currentId).catch(() => ""),
        ]);
        if (cancelled) return;
        setProxy(loadedProxy);
        setFullResSize(size);
        setHistory(initHistory(loadedEdit));
        setNotes(loadedNotes);
        proxySourceRef.current = loadedEdit.source;
        editOwnerRef.current = currentId;
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "could not open this photo");
          setProxy(null);
        }
      } finally {
        if (!cancelled) setLoadingImage(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [currentId]);

  /**
   * Swap the decoded original when the edit changes which one it is built on.
   *
   * Only fires when you adopt the camera JPEG, or undo back off it — the
   * initial load already fetched the right one. Without this the preview would
   * keep showing the RAW while the export wrote the JPEG.
   */
  useEffect(() => {
    if (!currentId || editOwnerRef.current !== currentId) return;
    if (proxySourceRef.current === edit.source) return;

    let cancelled = false;
    const wanted = edit.source;

    void (async () => {
      setLoadingImage(true);
      try {
        const loaded = await api.proxy(currentId, wanted);
        if (cancelled) return;
        setProxy(loaded);
        proxySourceRef.current = wanted;
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "could not open that original");
        }
      } finally {
        if (!cancelled) setLoadingImage(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentId, edit.source]);

  // Immediate neighbours still get an explicit nudge: arrow-key stepping is the
  // one access pattern worth predicting exactly. Everything else is covered by
  // the background warmer, which the filmstrip steers toward what is on screen.
  useEffect(() => {
    if (!currentId || images.length === 0) return;

    const index = images.findIndex((image) => image.id === currentId);
    if (index < 0) return;

    const neighbours = [images[index + 1], images[index - 1]].filter(
      (image): image is ImageSummary => image !== undefined,
    );

    const timer = window.setTimeout(() => {
      api.prioritise(neighbours.map((image) => image.id));
    }, 250);

    return () => window.clearTimeout(timer);
  }, [currentId, images]);

  // Progress of the background pass over the folder, so the one slow period is
  // visible rather than mysterious.
  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      try {
        const status = await api.warmStatus();
        if (cancelled) return;
        setWarm(status);
        if (!status.running) return; // Folder is fully cached; stop polling.
      } catch {
        return;
      }
      if (!cancelled) window.setTimeout(() => void poll(), 1500);
    };

    void poll();
    return () => {
      cancelled = true;
    };
  }, [images.length]);

  // ------------------------------------------------------------------ render

  // The renderer owns GL resources, so its lifetime is tied to the canvas and
  // nothing else. Clearing the ref on teardown matters: StrictMode mounts,
  // unmounts and remounts in development, and a stale ref to a disposed
  // renderer draws nothing at all.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    try {
      rendererRef.current = new Renderer(canvas);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "the GPU renderer could not start");
      return;
    }

    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!proxy || !rendererRef.current) return;
    try {
      rendererRef.current.setSource(proxy.pixels, proxy.width, proxy.height);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not upload the image to the GPU");
    }
  }, [proxy]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !proxy) return;

    // Coalesce to one draw per frame: a slider drag fires far more state
    // updates than the display can show.
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      try {
        // "Original" means without your adjustments — not off a different
        // original. A photo built on the camera JPEG must still be shown as
        // that JPEG, or Before would develop it as though it were RAW.
        const shown = showOriginal ? { ...neutralEdit(), source: edit.source } : edit;
        renderer.render(shown, { showMask: showMaskOverlay });

        // Mirror the export's rotate-and-crop step onto the preview canvas,
        // using the same helper, so the framing on screen is the framing on
        // disk. In crop mode this still runs when the photo is rotated: the
        // rectangle has to be dragged on the picture as it now stands.
        const framing = previewFraming(edit.crop, cropMode);
        const cropCanvas = cropCanvasRef.current;
        if (cropCanvas && !isFullFrame(framing)) {
          const size = cropOutputSize(framing, proxy.width, proxy.height);
          if (cropCanvas.width !== size.width || cropCanvas.height !== size.height) {
            cropCanvas.width = size.width;
            cropCanvas.height = size.height;
          }
          const ctx = cropCanvas.getContext("2d");
          if (ctx) {
            drawCropped(
              renderer.canvas,
              framing,
              proxy.width,
              proxy.height,
              ctx,
              size.width,
              size.height,
            );
          }
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "render failed");
      }
    });

    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [edit, proxy, showOriginal, showMaskOverlay, cropMode]);

  // ---------------------------------------------------------------- autosave

  useEffect(() => {
    if (!currentId || !proxy) return;
    // Switching photos changes currentId before the new edit has loaded, so a
    // pending save would write the previous photo's adjustments onto this one.
    if (editOwnerRef.current !== currentId) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);

    saveTimerRef.current = window.setTimeout(() => {
      void api
        .saveEdit(currentId, edit)
        .then(() => {
          setImages((current) =>
            current.map((image) =>
              image.id === currentId ? { ...image, edited: isEdited(edit) } : image,
            ),
          );
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : "could not save your edit");
        });
    }, AUTOSAVE_DELAY_MS);

    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, [edit, currentId, proxy]);

  /**
   * Write any pending edit for the open photo immediately.
   *
   * Adjustments are saved on a 700ms debounce, which is right while you are
   * dragging a slider and wrong the moment you decide the photo is finished.
   * The check mark is that decision, and the exporter — which may be a
   * different window entirely — renders from the *saved* sidecar. Without this
   * flush, marking a photo a moment after your last tweak can export the
   * version from before it.
   */
  const flushEdit = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const owner = editOwnerRef.current;
    if (!owner || owner !== currentId) return;

    try {
      await api.saveEdit(owner, edit);
      setImages((current) =>
        current.map((image) =>
          image.id === owner ? { ...image, edited: isEdited(edit) } : image,
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not save your edit");
    }
  }, [currentId, edit]);

  // ------------------------------------------------------- chat suggestions

  // Measured once per photo; the reading below then tracks the exposure slider,
  // so a frame you have already lifted stops being described as too dark.
  const tone = useMemo(() => (proxy ? analyseTone(proxy) : null), [proxy]);
  const toneReading = useMemo(
    () => (tone ? readTone(tone, edit.globals.exposure) : null),
    [tone, edit.globals.exposure],
  );

  const suggestions = useMemo(
    () =>
      chatSuggestions({
        edit: currentId ? edit : null,
        tone: toneReading,
        notes,
        recipeName: recipes.find((recipe) => recipe.id === edit.recipe)?.name ?? null,
        portrait: proxy ? proxy.height > proxy.width : false,
      }),
    [currentId, edit, toneReading, notes, recipes, proxy],
  );

  // ----------------------------------------------------------------- actions

  const applyEdit = useCallback((next: Edit, label: string) => {
    setHistory((current) => push(current, next, label));
  }, []);

  const commit = useCallback(() => {
    setHistory((current) => ({ ...current, lastLabel: null, lastAt: 0 }));
  }, []);

  const applyRecipe = useCallback((recipe: Recipe) => {
    setHistory((current) =>
      pushDiscrete(current, {
        ...current.present,
        globals: recipe.globals,
        // Swap out the previous recipe's masks but keep anything the user drew
        // by hand — switching looks should not discard their local work.
        masks: [
          ...current.present.masks.filter((mask) => mask.origin === "manual"),
          ...(recipe.masks ?? []),
        ],
        recipe: recipe.id,
      }),
    );
  }, []);

  /** Keep what the camera did. One undo takes it back, masks included. */
  const keepCameraLook = useCallback(() => {
    setHistory((current) => pushDiscrete(current, adoptCameraJpeg(current.present)));
    setSelectedMaskId(null);
    setCompareMode("none");
  }, []);

  const resetAll = useCallback(() => {
    setHistory((current) => pushDiscrete(current, neutralEdit()));
    setSelectedMaskId(null);
  }, []);

  const saveCurrentAsRecipe = useCallback(async () => {
    const name = window.prompt("Name this recipe");
    if (!name?.trim()) return;

    const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!id) {
      setError("that name has no usable characters");
      return;
    }

    try {
      await api.saveRecipe({
        id,
        name: name.trim(),
        description: "",
        globals: edit.globals,
        // Tonal and edge-relative masks belong to the look; hand-placed ones
        // belong to this photograph.
        masks: edit.masks
          .filter((mask) => mask.geometry.kind === "full" || mask.geometry.kind === "linear")
          .map((mask) => ({ ...mask, origin: "recipe" as const })),
        builtin: false,
      });
      setRecipes(await api.recipes());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not save the recipe");
    }
  }, [edit]);

  const runChat = useCallback(
    async (request: string) => {
      if (!currentId || !canvasRef.current) throw new Error("no photo open");

      // Send what is on screen right now, so the assistant reasons about the
      // photo as edited rather than the untouched RAW.
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasRef.current!.toBlob(resolve, "image/png"),
      );
      if (!blob) throw new Error("could not capture the current preview");

      const result = await api.chat(currentId, request, edit, blob);
      setHistory((current) => pushDiscrete(current, result.edit));
      setNotes(result.notes);
      return result;
    },
    [currentId, edit],
  );

  const saveNotes = useCallback(
    (next: string) => {
      setNotes(next);
      if (!currentId) return;
      void api.saveNotes(currentId, next).catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "could not save notes");
      });
    },
    [currentId],
  );

  const copyLookToSelection = useCallback(async () => {
    if (!currentId) return;

    // With nothing ticked, fall back to everything the filter is showing. A
    // disabled button with no obvious way to enable it is a dead end, and this
    // is the thing the user almost always means.
    const targets =
      selection.size > 0
        ? [...selection]
        : applyFilter(images, filter)
            .map((image) => image.id)
            .filter((id) => id !== currentId);

    if (targets.length === 0) return;

    if (selection.size === 0) {
      const ok = window.confirm(
        `Apply this photo's look to all ${targets.length} photos currently shown?\n\n` +
          "This replaces their existing adjustments. Tick individual photos first to be selective.",
      );
      if (!ok) return;
    }

    setBusy(`Applying look to ${targets.length} photo${targets.length === 1 ? "" : "s"}…`);
    try {
      await api.saveEdit(currentId, edit);
      const result = await api.copyLook(currentId, targets, true);
      setImages(await api.images());
      setSelection(new Set());
      if (result.failed.length > 0) {
        setError(`${result.failed.length} photo(s) could not be updated`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not copy the look");
    } finally {
      setBusy(null);
    }
  }, [currentId, edit, selection, images, filter]);

  const runExport = useCallback(
    async (ids: string[], destination: string, groupByRating = false) => {
      if (ids.length === 0 || batch !== null) return;

      cancelBatchRef.current = false;
      setFailures([]);
      const collected: { id: string; error: string }[] = [];
      const root = destination.trim() || "Exported";

      for (const [index, id] of ids.entries()) {
        if (cancelBatchRef.current) break;
        setBatch({ done: index, total: ids.length, currentId: id, detail: "decoding" });

        try {
          // Use the in-memory edit for the open photo so an unsaved change is
          // never silently dropped from a batch.
          const target = id === currentId ? edit : await api.edit(id);
          // The rating comes from the catalog rather than the edit: it
          // describes the photograph, not how to render it.
          const rating = images.find((image) => image.id === id)?.rating ?? 0;
          const folder = groupByRating ? `${root}/${ratingFolder(rating)}` : root;

          await exportFullResolution(id, target, {
            destination: folder,
            onProgress: (progress) =>
              setBatch({
                done: index,
                total: ids.length,
                currentId: id,
                detail:
                  progress.phase === "rendering"
                    ? `tile ${progress.tile}/${progress.tiles}`
                    : progress.phase,
              }),
          });
        } catch (cause) {
          // One bad frame must not cost the rest of the batch.
          collected.push({
            id,
            error: cause instanceof Error ? cause.message : "export failed",
          });
        }
      }

      setBatch(null);
      setFailures(collected);
      if (collected.length === 0) {
        setError(null);
      }
    },
    [batch, currentId, edit, images],
  );

  // ------------------------------------------------------- continuous export

  /**
   * Every change to the open photo pushes the exporter back a beat, and marks
   * that photo's file stale if it has already been sent.
   *
   * `past.length` is what separates editing from loading: opening a photo
   * installs its stored edit with an empty history, so only a change *you*
   * made counts.
   */
  useEffect(() => {
    if (history.past.length === 0) return;
    lastEditRef.current = Date.now();
    const owner = editOwnerRef.current;
    if (owner) setAutoState((current) => markStale(current, owner));
  }, [edit, history.past.length]);

  /** Learn what is already on disk, so switching this on does not re-render a
   *  shoot that was exported yesterday. */
  useEffect(() => {
    if (!autoExport) return;
    let cancelled = false;
    void (async () => {
      try {
        const existing = await api.listExports(autoDestination.trim() || "Exported");
        if (!cancelled) {
          setAutoState((current) => ({
            ...current,
            done: new Set([...current.done, ...Object.keys(existing)]),
          }));
        }
      } catch {
        // Not fatal: worst case a photo is written a second time, and the
        // exporter overwrites by name so that costs time, never duplicates.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [autoExport, autoDestination]);

  /**
   * Re-read the catalogue while exporting, so marks made elsewhere are seen.
   *
   * The point of running the exporter on its own port is that the heavy
   * rendering happens somewhere other than the window you are rating in. That
   * only works if this instance notices the checks you tick over there, and a
   * page that loaded its list once at startup never would.
   */
  useEffect(() => {
    if (!autoExport) return;

    const poll = window.setInterval(() => {
      void api
        .images()
        .then((latest) => {
          setImages((current) => {
            // Keep whatever this window has open: a rating typed here has
            // already been applied locally and may not have reached the
            // server yet, and taking the server's word for it would make the
            // stars flicker back under your hands.
            const open = current.find((image) => image.id === editOwnerRef.current);
            return open
              ? latest.map((image) => (image.id === open.id ? open : image))
              : latest;
          });
        })
        .catch(() => {
          // A missed poll is harmless; the next one is five seconds away.
        });
    }, 5000);

    return () => window.clearInterval(poll);
  }, [autoExport]);

  /**
   * The exporter itself: one photo at a time, only while you are not editing.
   *
   * Polls rather than reacting, because the thing it waits for is the *absence*
   * of activity, which no event announces.
   */
  useEffect(() => {
    if (!autoExport) return;

    const timer = window.setInterval(() => {
      if (autoBusyRef.current) return;
      if (
        !mayStart({
          enabled: autoExport,
          msSinceEdit: Date.now() - lastEditRef.current,
          batchRunning: batch !== null,
          loadingImage,
          active: autoState.active,
        })
      ) {
        return;
      }

      const id = nextExport(images, autoState);
      if (!id) return;

      autoBusyRef.current = true;
      setAutoState((current) => ({ ...current, active: id }));

      void (async () => {
        try {
          // The open photo's in-memory edit may be newer than the saved one.
          const target = id === currentId ? edit : await api.edit(id);
          const rating = images.find((image) => image.id === id)?.rating ?? 0;
          const root = autoDestination.trim() || "Exported";

          await exportFullResolution(id, target, {
            destination: `${root}/${ratingFolder(rating)}`,
            // Overwrite by name. A photo revised after being marked replaces
            // its own file instead of leaving -1, -2, -3 behind it.
            overwrite: true,
          });
          setAutoState((current) => markDone(current, id));
        } catch (cause) {
          setAutoState((current) =>
            markFailed(current, id, cause instanceof Error ? cause.message : "export failed"),
          );
        } finally {
          autoBusyRef.current = false;
        }
      })();
    }, 1000);

    return () => window.clearInterval(timer);
  }, [autoExport, autoDestination, autoState, images, batch, loadingImage, currentId, edit]);

  const rate = useCallback(
    async (change: { rating?: number; flag?: PhotoFlag }) => {
      if (!currentId) return;
      // Commit the adjustments before the verdict. Rating a photo is a
      // statement about it as it stands now, and anything reading the sidecar
      // afterwards — the exporter above all — must see that version.
      await flushEdit();
      // Update locally first: rating a run of photos should feel immediate.
      setImages((current) =>
        current.map((image) =>
          image.id === currentId ? { ...image, ...change } : image,
        ),
      );
      try {
        const saved = await api.setRating(currentId, change);
        setImages((current) =>
          current.map((image) => (image.id === currentId ? { ...image, ...saved } : image)),
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "could not save the rating");
      }
    },
    [currentId, flushEdit],
  );

  const step = useCallback(
    (delta: number) => {
      // Step through what is on screen, so a filter actually narrows the pass.
      const strip = applyFilter(images, filter);
      if (strip.length === 0) return;

      const index = strip.findIndex((image) => image.id === currentId);
      const next = strip[Math.min(Math.max(index + delta, 0), strip.length - 1)];
      if (next) setCurrentId(next.id);
    },
    [images, filter, currentId],
  );

  /** Turn the photo, carrying any crop into the new orientation with it. */
  const turnPhoto = useCallback(
    (quarterTurns: number) => {
      if (!proxy) return;
      setHistory((current) => {
        const rotated = rotateCrop(current.present.crop, quarterTurns);
        const aspect = rotatedAspect(proxy.width, proxy.height, rotated.turns);
        return pushDiscrete(current, {
          ...current.present,
          crop: constrainCrop(rotated, aspect),
        });
      });
    },
    [proxy],
  );

  // -------------------------------------------------------------- shortcuts

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setHistory((current) => (event.shiftKey ? redo(current) : undo(current)));
      } else if (event.key === "\\") {
        event.preventDefault();
        setShowOriginal(true);
      } else if (event.key >= "0" && event.key <= "5") {
        event.preventDefault();
        void rate({ rating: Number(event.key) });
      } else if (event.key.toLowerCase() === "p") {
        event.preventDefault();
        void rate({ flag: currentImage?.flag === "pick" ? "none" : "pick" });
      } else if (event.key.toLowerCase() === "x") {
        event.preventDefault();
        void rate({ flag: currentImage?.flag === "reject" ? "none" : "reject" });
      } else if (event.key.toLowerCase() === "c") {
        event.preventDefault();
        setCropMode((current) => !current);
      } else if (event.key === "[" || event.key === "]") {
        event.preventDefault();
        turnPhoto(event.key === "]" ? 1 : -1);
      } else if (event.key === "ArrowRight") {
        step(1);
      } else if (event.key === "ArrowLeft") {
        step(-1);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "\\") setShowOriginal(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [step, rate, currentImage, turnPhoto]);

  const selectedMask = edit.masks.find((mask) => mask.id === selectedMaskId) ?? null;

  // The aspect the crop rectangle is held to while dragging, in real
  // proportions. "Original" resolves against the photo rather than a constant.
  const visibleImages = useMemo(() => applyFilter(images, filter), [images, filter]);

  // Stable identity so the filmstrip's observer is not torn down every render.
  const handleVisibleChange = useCallback((ids: string[]) => api.prioritise(ids), []);

  // Everything spatial downstream — the crop rectangle, the aspect locks, the
  // overlay — works in the frame after rotation, not the sensor's.
  const imageAspect = proxy
    ? rotatedAspect(proxy.width, proxy.height, edit.crop.turns)
    : 1.5;
  const preset = ASPECT_PRESETS.find((item) => item.id === aspectPreset);
  const lockedRatio =
    aspectPreset === "original" ? imageAspect : (preset?.ratio ?? null);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__title">
          <strong>Photonic</strong>
          <span className="topbar__folder">{config?.folder ?? "…"}</span>
          {warm && warm.running && warm.ready < warm.total && (
            <span
              className="topbar__warm"
              title="Decoding the rest of the folder in the background. Once a photo is cached it opens instantly, including after a restart."
            >
              caching {warm.ready}/{warm.total}
            </span>
          )}
        </div>

        <div className="topbar__actions">
          <StarRating
            rating={currentImage?.rating ?? 0}
            flag={currentImage?.flag ?? "none"}
            disabled={!currentId}
            onRate={(rating) => void rate({ rating })}
            onFlag={(flag) => void rate({ flag })}
          />

          <span className="topbar__divider" />

          <button type="button" onClick={() => setHistory(undo)} disabled={!canUndo(history)}>
            Undo
          </button>
          <button type="button" onClick={() => setHistory(redo)} disabled={!canRedo(history)}>
            Redo
          </button>
          <button type="button" onClick={resetAll} disabled={!isEdited(edit)}>
            Reset
          </button>

          <span className="topbar__divider" />

          {/* A toggle, not press-and-hold. Holding worked but read as broken:
              a click — the obvious thing to do to a button — flashed the
              original for a frame and put it straight back, which looks
              exactly like nothing happening. Holding still works, on `\`. */}
          <button
            type="button"
            className={showOriginal ? "is-active" : ""}
            onClick={() => {
              setShowOriginal(!showOriginal);
              setCompareMode("none");
            }}
            disabled={!currentId}
            title="Show the photo as it came off the camera, before your edits (or hold \ )"
          >
            Before
          </button>
          <button
            type="button"
            className={compareMode === "sooc" ? "is-active" : ""}
            onClick={() => {
              setCompareMode(compareMode === "sooc" ? "none" : "sooc");
              setShowOriginal(false);
            }}
            disabled={!currentImage?.has_jpeg}
            title="Show the camera's own JPEG in full"
          >
            vs Camera
          </button>
          {compareMode === "sooc" && (
            <button
              type="button"
              className="primary"
              onClick={keepCameraLook}
              disabled={edit.source === "jpeg"}
              title={
                edit.source === "jpeg"
                  ? "This photo is already built on the camera JPEG"
                  : "Build this photo on the camera's JPEG instead of the RAW. Undo takes it back."
              }
            >
              ✓ Keep this
            </button>
          )}

          <button
            type="button"
            className={cropMode ? "is-active" : ""}
            onClick={() => setCropMode(!cropMode)}
            disabled={!currentId}
            title="Crop and straighten (C)"
          >
            Crop
          </button>

          <span className="topbar__divider" />

          <label className="zoom">
            Zoom
            <input
              type="range"
              min={0.4}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
          </label>

          <span className="topbar__divider" />

          <button
            type="button"
            onClick={() => void copyLookToSelection()}
            disabled={!currentId || busy !== null}
            title={
              selection.size === 0
                ? "Applies to every photo currently shown. Tick photos in the filmstrip to be selective."
                : `Apply this photo's look to ${selection.size} ticked photo${selection.size === 1 ? "" : "s"}, matching exposure`
            }
          >
            {selection.size > 0
              ? `Copy look → ${selection.size} ticked`
              : `Copy look → all shown (${Math.max(visibleImages.length - 1, 0)})`}
          </button>
        </div>
      </header>

      {error && (
        <div className="banner banner--error">
          {error}
          <button type="button" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}

      <main className="workspace">
        <Viewer
          canvasRef={canvasRef}
          imageId={currentId}
          edit={edit}
          selectedMask={selectedMask}
          showOriginal={showOriginal}
          compareMode={compareMode}
          zoom={zoom}
          busy={busy}
          loading={loadingImage}
          cropCanvasRef={cropCanvasRef}
          cropMode={cropMode}
          imageAspect={imageAspect}
          lockedRatio={lockedRatio}
          onChange={applyEdit}
          onCommit={commit}
          onCropChange={(crop) => applyEdit({ ...edit, crop }, "crop.drag")}
        />

        <aside className="sidebar">
          <RecipeStrip
            proxy={proxy}
            imageId={currentId}
            hasCameraJpeg={currentImage?.has_jpeg ?? false}
            recipes={recipes}
            activeRecipe={edit.recipe}
            onApply={applyRecipe}
            onSaveCurrent={() => void saveCurrentAsRecipe()}
          />

          {/* Keyed on the photo so the conversation, its result and any error
              belong to that photo and do not follow you to the next one. */}
          <ChatBox
            key={currentId ?? "none"}
            disabled={!currentId || busy !== null}
            notes={notes}
            suggestions={suggestions}
            onSend={runChat}
            onUndo={() => setHistory(undo)}
            onNotesChange={saveNotes}
          />

          <ExportPanel
            images={images}
            currentId={currentId}
            selection={selection}
            progress={batch}
            failures={failures}
            onExport={(ids, destination, group) => void runExport(ids, destination, group)}
            auto={{
              enabled: autoExport,
              destination: autoDestination,
              pending: pendingExports(images, autoState).length,
              done: autoState.done.size,
              active: autoState.active,
              failures: autoState.failures,
              onToggle: setAutoExport,
              onDestinationChange: setAutoDestination,
            }}
            onCancel={() => {
              cancelBatchRef.current = true;
            }}
          />

          <CropPanel
            edit={edit}
            sourceWidth={fullResSize?.width ?? proxy?.width ?? 0}
            sourceHeight={fullResSize?.height ?? proxy?.height ?? 0}
            active={cropMode}
            aspect={aspectPreset}
            onChange={applyEdit}
            onCommit={commit}
            onToggle={setCropMode}
            onAspectChange={setAspectPreset}
          />

          <SliderPanel edit={edit} onChange={applyEdit} onCommit={commit} />

          <MaskPanel
            edit={edit}
            selectedMaskId={selectedMaskId}
            showMaskOverlay={showMaskOverlay}
            onChange={applyEdit}
            onCommit={commit}
            onSelectMask={setSelectedMaskId}
            onToggleOverlay={setShowMaskOverlay}
          />
        </aside>
      </main>

      <footer className="bottombar">
        <div className="filterbar">
          {FILTERS.map((option) => {
            const count = applyFilter(images, option.id).length;
            return (
              <button
                key={option.id}
                type="button"
                className={filter === option.id ? "is-active" : ""}
                onClick={() => setFilter(option.id)}
                disabled={count === 0 && option.id !== "all"}
              >
                {option.label} <em>{count}</em>
              </button>
            );
          })}
          <span className="filterbar__spacer" />

          <button
            type="button"
            onClick={() => setSelection(new Set(visibleImages.map((image) => image.id)))}
            disabled={visibleImages.length === 0}
            title="Select every photo currently shown, ready to copy a look onto them"
          >
            Select all shown
          </button>
          {selection.size > 0 && (
            <button type="button" onClick={() => setSelection(new Set())}>
              Clear ({selection.size})
            </button>
          )}
        </div>

        <Filmstrip
          images={visibleImages}
          currentId={currentId}
          selection={selection}
          onSelect={setCurrentId}
          onToggleSelect={(id) =>
            setSelection((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
          onVisibleChange={handleVisibleChange}
        />
      </footer>
    </div>
  );
}
