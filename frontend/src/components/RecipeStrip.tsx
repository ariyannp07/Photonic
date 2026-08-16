/**
 * Recipe previews: the photo you are editing, rendered under every recipe.
 *
 * Choosing a look by name means guessing. Choosing it by looking at your own
 * photo under each one does not — and since the proxy is already on the GPU,
 * rendering nine variants costs a few milliseconds.
 *
 * The camera's own JPEG sits alongside them as a reference tile.
 */

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Renderer } from "../gl/renderer";
import type { Edit, ProxyImage, Recipe } from "../types";

const TILE_WIDTH = 168;

interface RecipeStripProps {
  proxy: ProxyImage | null;
  imageId: string | null;
  hasCameraJpeg: boolean;
  recipes: Recipe[];
  activeRecipe: string | null;
  onApply: (recipe: Recipe) => void;
  onSaveCurrent: () => void;
}

export function RecipeStrip({
  proxy,
  imageId,
  hasCameraJpeg,
  recipes,
  activeRecipe,
  onApply,
  onSaveCurrent,
}: RecipeStripProps) {
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const rendererRef = useRef<Renderer | null>(null);

  useEffect(() => {
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!proxy || recipes.length === 0) {
      setPreviews({});
      return;
    }

    let cancelled = false;
    const urls: string[] = [];

    const run = async () => {
      try {
        if (!rendererRef.current) {
          rendererRef.current = new Renderer(document.createElement("canvas"));
        }
        const renderer = rendererRef.current;
        renderer.setSource(proxy.pixels, proxy.width, proxy.height);

        const scale = TILE_WIDTH / proxy.width;
        const tile = document.createElement("canvas");
        tile.width = TILE_WIDTH;
        tile.height = Math.max(1, Math.round(proxy.height * scale));
        const ctx = tile.getContext("2d");
        if (!ctx) throw new Error("no 2d context");

        const next: Record<string, string> = {};
        for (const recipe of recipes) {
          if (cancelled) break;
          const preview: Edit = {
            version: 1,
            source: "raw",
            globals: recipe.globals,
            // Preview with the recipe's own masks, or the tile would advertise
            // a look the photo will not actually get.
            masks: recipe.masks ?? [],
            crop: { x: 0, y: 0, w: 1, h: 1, angle: 0, turns: 0 },
            recipe: recipe.id,
          };
          renderer.render(preview);
          ctx.drawImage(renderer.canvas, 0, 0, tile.width, tile.height);

          const blob = await new Promise<Blob | null>((resolve) =>
            tile.toBlob(resolve, "image/jpeg", 0.85),
          );
          if (!blob) continue;
          const url = URL.createObjectURL(blob);
          urls.push(url);
          next[recipe.id] = url;
          // Paint each tile as it finishes rather than after all of them.
          if (!cancelled) setPreviews((current) => ({ ...current, [recipe.id]: url }));
        }
        if (!cancelled) setError(null);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "preview failed");
      }
    };

    void run();

    return () => {
      cancelled = true;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [proxy, recipes]);

  if (error) {
    return <div className="recipes recipes--error">Recipe previews unavailable: {error}</div>;
  }

  return (
    <div className="recipes">
      <div className="recipes__head">
        <span>Recipes</span>
        <button type="button" className="linkbutton" onClick={onSaveCurrent}>
          Save current…
        </button>
      </div>
      <div className="recipes__grid">
        {hasCameraJpeg && imageId && (
          <div className="recipe recipe--reference" title="Straight out of camera">
            <img src={api.soocUrl(imageId)} alt="Camera JPEG" />
            <span className="recipe__name">Camera JPEG</span>
          </div>
        )}
        {recipes.map((recipe) => (
          <button
            key={recipe.id}
            type="button"
            className={`recipe ${activeRecipe === recipe.id ? "is-active" : ""}`}
            onClick={() => onApply(recipe)}
            title={recipe.description || recipe.name}
          >
            {previews[recipe.id] ? (
              <img src={previews[recipe.id]} alt={recipe.name} />
            ) : (
              <span className="recipe__placeholder" />
            )}
            <span className="recipe__name">{recipe.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
