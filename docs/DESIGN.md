# Photonic — Design

A local, non-destructive RAW photo editor with its own WebGL2 rendering pipeline,
a Lightroom-inspired control surface, and an optional in-app assistant that
proposes slider and mask changes.

Built and measured primarily with 40 MP Fujifilm X-T50 RAF files. Decoding is
LibRaw-backed, while the catalog explicitly recognizes RAF, CR2, CR3, NEF, ARW,
DNG, ORF and RW2 RAW files plus JPEGs.

## Principles

1. **The original is never modified.** Edits live in namespaced XMP sidecars
   under `.photonic/edits/` in the selected photo folder.
2. **One edit pipeline.** Preview and export run the same GLSL passes. Their
   demosaicing differs for performance, but sharing the adjustment code prevents
   two independent renderers from drifting apart.
3. **Your eye stays in the loop.** Chat proposes visible slider moves you can undo;
   it never silently finishes a photo for you.
4. **Local editing is first-class.** Global sliders alone cannot produce an
   editorial result. Masks are core, not an afterthought.

## Performance budget

Development measurements on the target machine (Apple M2, 16 GB) with a 40 MP
RAF; these are reference figures rather than cross-platform guarantees:

| Operation | Measured | Role |
|---|---|---|
| Embedded JPEG thumbnail | 0.01 s | Filmstrip |
| Full-frame linear demosaic → 2400px proxy | ~2.4 s | Cold image open |
| Slider drag (GPU) | ~2 ms | Real-time editing |
| Full-res AHD decode | 16.5 s | Export only |

## Architecture

```
┌─ Browser ──────────────────────────────────┐
│  React UI ──▶ EditState (immutable)        │
│                    │                        │
│                    ▼                        │
│           WebGL2 Renderer  ◀── proxy tex    │
│           (4-pass GLSL)                     │
│                    │                        │
│         preview ◀──┴──▶ tiled full-res      │
└────────────────────┬────────────────────────┘
                     │ HTTP (localhost)
┌────────────────────▼────────────────────────┐
│  FastAPI                                     │
│   catalog · raw_decode · proxy_cache         │
│   edits_store (XMP) · recipes · vision       │
│   export_writer (JPEG + EXIF)                │
└──────────────────────────────────────────────┘
```

### Colour pipeline

Working space is **linear sRGB, scene-referred**. The proxy is decoded with
`gamma=(1,1)`, `no_auto_bright=True`, `use_camera_wb=True` so highlight headroom
survives into the editor — which is what makes "bright and airy" lifts hold
together instead of clipping.

The pipeline is **hybrid**, not purely scene-referred. Exposure and white
balance run in linear light, where they are physically meaningful; everything
after that runs in a display domain, where the sliders behave the way a
Lightroom user expects. darktable's fully scene-referred ordering is more
defensible in theory but harder to get a pleasing result from by feel, which is
the opposite of the goal here.

Pass order:

*Linear light*
1. White balance (temperature / tint), luminance-normalised so it does not
   double as an exposure control
2. Exposure (linear multiply)
3. **Base curve** — a fixed 3.5× gain followed by an ACES filmic fit

### The base curve, and why it is not optional

A Fujifilm RAF decoded with camera white balance and `no_auto_bright` sits about
**1.8 stops below** where the camera's own JPEG places middle grey. That is
sensor headroom the manufacturer reserves for highlight recovery, and every RAW
developer applies a base rendering to bring it back.

Photonic originally had none, with three consequences that all looked like
separate problems:

* Photos opened dark and flat — measured p50 of 52 against the camera JPEG's 110.
* The filmstrip thumbnail (the camera's JPEG) visibly disagreed with the editor.
* Recipes reached for large shadow lifts to compensate, which produced haze.

The fix is a fixed gain plus a filmic curve, verified against the camera's own
rendering across daylight, overcast and night frames:

| Frame | Camera JPEG (p2/p50/p98, std) | Photonic neutral |
|---|---|---|
| DSCF0435 | 7 / 114 / 195, 68 | 8 / 120 / 197, 68 |
| DSCF0443 | 16 / 110 / 134, 39 | 19 / 112 / 139, 38 |
| DSCF0452 | 6 / 44 / 202, 50 | 5 / 46 / 218, 53 |

The gain is deliberately **fixed**, not scene-adaptive: an auto-brightness that
varies per frame would make a look land differently on every photo and break
copy-look.

*Display domain (sRGB-encoded)*
4. Tone regions: highlights and shadows as **gamma** adjustments; whites and
   blacks as endpoint moves (see below)
5. Contrast (smoothstep-based, so it cannot crush the endpoints)
6. Tone curve (monotone cubic — see below)
7. Dehaze
8. HSL mixer (8 bands × hue/sat/lum)
9. Colour grading (shadows / midtones / highlights)
10. Vibrance (skin-protected), saturation

*Pass 2 + 3: separable blur at quarter resolution*

*Pass 4: neighbourhood effects*
11. Clarity, edge-aware denoise, unsharp mask, vignette, grain

The tone curve uses **monotone cubic** (Fritsch–Carlson) interpolation rather
than Catmull-Rom. Catmull-Rom overshoots between closely-spaced handles, which
shows up in the image as a bright halo where a smooth roll was requested.

### Shadows and highlights are gamma moves, not offsets

The intuitive formulation is additive:

    c += k * weight(luma) * (1 - c)

It is a trap. A darker pixel gets both a larger `weight` and a larger `(1 - c)`,
so the two terms compound and every tone below the pivot converges on the same
output value. Measured on a real frame at `shadows +36`, it took a 13..63 range
to 98..103 — a flat grey card. That was the source of the "everything looks
hazy" failure.

Shadows and highlights are therefore **gamma adjustments** blended by a region
weight. Gamma is monotonic and expands the region it lifts, so shadow detail
separates rather than collapsing. Whites and blacks are endpoint moves, which is
what those controls actually mean and what lets a recipe set a deliberate black
point without fogging the frame.

### Colour grading strength

Grading pushes chroma only — the tint's own luminance is subtracted, so it moves
colour rather than brightness. The scaling factor is load-bearing: at the
original 0.5, a grading strength of 12 shifted pixels by roughly 3/255, which is
invisible, and every "look" collapsed into the same neutral rendering.

## Recipes

Recipes are built from **colour first** — split-toning between tonal zones,
hue-band shaping, curve shape — with tonal masks doing local work. Exposure and
shadow moves stay deliberately small, because leaning on them is what flattens a
photograph.

Recipes carry masks, restricted to two forms that mean the same thing in any
photograph:

* a **luminance range** (`full` geometry + range) — "the lamps", "the shade"
* a **gradient from a frame edge** (`linear`) — "the sky"

A hand-placed radial is tied to where the subject happens to sit, so masks are
tagged `origin: manual | recipe`, and only recipe masks travel when a look is
copied across a selection.

`tests/test_recipe_design.py` encodes these constraints — maximum shadow lift,
minimum grading strength, hue separation between zones, mask transferability —
so the haze cannot come back unnoticed.

Masks are evaluated inside pass 1: the point-op chain is a pure function
`adjust(rgb, params)`, so each mask re-evaluates it with modified params and
blends by mask weight. Mask geometry is stored in **normalized image
coordinates**, so the identical shader runs at full resolution during export
with no change.

### Export

The full-resolution linear decode is cached in memory for the current export and
served as **1024px tiles with a 128px halo** (the halo feeds the
neighbourhood-dependent blur/sharpen passes).
128 rather than 64 because clarity's blur reaches ~32px on the 2400px proxy,
which scales to ~103px on a 40MP frame — a 64px halo would have shown a visible
grid in the exported file.
The browser renders each tile through the same shader, assembles a full-size
canvas, and encodes JPEG q95. The backend writes it to `Exported/`; when a
paired camera JPEG exists, it copies usable EXIF while dropping the stale
thumbnail and normalizing orientation.

Tiling is unconditional. A single 40MP RGBA16F texture is 321 MB, which is too
tight alongside browser overhead on a 16 GB unified-memory machine.

### Tiles must know where they are

Anything positional — mask geometry, the vignette, grain — is defined against
the whole frame in normalized coordinates. A tile renderer receives *tile-local*
UVs, so without a correction each tile evaluates those effects as though it were
the entire photograph, and the tile boundaries appear as bands across the export.

The renderer therefore takes a `TilePlacement` (offset and scale in image UV)
and derives an `imageUV` for all positional work, while the source texture is
still sampled with local UVs. The preview passes the identity placement. The
offset is the *halo's* top-left corner, not the tile core's.

The same transform fixes a second latent bug: mask coordinates are quoted with
y increasing downward (matching the on-screen handles), but GL UVs run upward,
so gradient masks were being applied upside-down — a "sky" mask landed on the
foreground.

A seam check that only measures one-pixel discontinuities will not catch this.
A gradient mask offset per tile produces a *uniform* shift across each tile,
which is glaring to the eye but barely moves the derivative at the boundary. The
regression guard in `exportTiled.test.ts` asserts continuity in image space
instead: the last core pixel of one tile and the first of the next must map to
adjacent image UVs.

## Caching, and why browsing feels instant

A cold X-Trans proxy decode is about 2.4 s on the target machine. Prefetching
only neighbouring frames helps when stepping forward through a shoot, but not
when clicking around the filmstrip — which is how culling actually works.

The fix is to pay the decode **once per photo, ever**, across three tiers:

| Tier | Cost | Scope |
|---|---|---|
| Memory LRU (16) | instant | this session |
| Disk (`.photonic/proxies/`) | ~40 ms | survives restarts |
| Decode | ~2.4 s on the target machine | first sight of a photo only |

On top of that, a background `Warmer` decodes the whole folder with two workers,
and the filmstrip reports which frames are scrolled into view (via
`IntersectionObserver`, debounced) so those jump the queue. What is on screen is
the best available prediction of what will be clicked next.

In the original 111-frame cache benchmark, random-access opens from the disk
cache averaged **38 ms** (max 43), and **37 ms after restarting the process**.
The proxy decoder has since traded a slower cold decode for better detail, so the
old full-folder warm time is no longer quoted.

Two workers, not more: warming must never slow down the photo the user just
clicked, and that request is served on its own thread.

The trade is disk — ~30 MB per photo, ~3.4 GB for this folder. That is a
deliberate choice: it is reclaimable via `DELETE /api/cache`, and the folder
works without it. The cache key includes `PROXY_CACHE_VERSION`, so changing the
decode settings or proxy size invalidates old files rather than silently
rendering with yesterday's pipeline.

## Ratings

Ratings and flags live in the same sidecar as the edit but are **not** part of
`Edit`. They describe the photograph, not how to render it, and folding them in
would mean copying a look across a selection also stamped the source's rating
onto every frame — silently destroying a cull. `Sidecar` wraps the two, and
`save_edit` / `save_rating` each preserve the other half.

The rating goes in the standard `xmp:Rating` attribute rather than inside
Photonic's JSON blob. XMP-aware software can recognize the field if it reads the
sidecar, although tools that only scan beside the original will not discover
files under `.photonic/edits/` automatically.

`reject` marks a frame; it never deletes anything. Rejected frames are excluded
from the star-threshold and "Everything" export scopes — a later decision to cut
should outrank an earlier rating — but an explicit selection still wins, because
picking a frame by hand is a deliberate instruction.

Resetting an edit keeps the rating. Selection decisions are made across a whole
shoot, and clearing one photo's adjustments should not quietly discard that.

## Crop

Cropping a 40 MP frame should behave like the sensor headroom it is: take a third
of the width and you should still get a real 2636px file, not an upscaled
preview. So the crop is applied **after** the required full-resolution tiles are
rendered at native resolution. Every output pixel comes from the source
resolution, and nothing is resampled unless the frame is straightened.

Measured on DSCF0443 (7752×5178): a crop to 34% of the width yields 2636×1761,
4.6 MP, resolving individual minarets and street lamps.

The crop rectangle is axis-aligned in a frame rotated by `angle` about the image
centre, with x/y/w/h as fractions of the original. Rotation is computed in a
space where one unit is the same distance on both axes, or the rectangle shears
on a non-square image.

Straightening a full-frame crop pulls its corners outside the picture, which
would leave blank wedges in the export, so `constrainCrop` shrinks about the
centre — by bisection — until every corner fits.

Tiles that the crop cannot see are never fetched or rendered. On the example
above that skips 36 of 48 tiles and roughly halves the export time.

### Known limitation

The proxy uses a full-frame, fast linear demosaic followed by a 2400px Lanczos
downscale; export uses full-resolution AHD. Fine detail and sharpening therefore
render slightly differently between preview and final. Tone and colour pass
through the same shaders, and sharpen/denoise radii scale with resolution to
keep the two close.

## Storage

```
<photo folder>/
  DSCF0452.RAF                      ← source, never modified
  DSCF0452.JPG                      ← camera JPEG, reference only
  DSCF0452.RAF.xmp                  ← darktable's sidecar, NEVER touched
  .photonic/
    edits/DSCF0452.xmp              ← Photonic's sidecar (own namespace)
    proxies/<sha1>-v<version>.npy   ← keyed, versioned proxy cache
    thumbs/<sha1>.jpg
    recipes/*.json
  Exported/
    DSCF0452.jpg                    ← full-res output; paired-JPEG EXIF copied when available
```

Photonic writes valid XMP under its own `photonic:` namespace, in its own
subdirectory. It deliberately does **not** attempt darktable-compatible XMP:
darktable encodes module parameters as version-specific packed binary blobs, and
a partial reimplementation would silently corrupt real edits.

## Chat

The backend invokes the locally authenticated `claude` CLI in headless mode
(`claude -p --output-format json`) with the current rendered preview, request,
parameters and saved notes. The CLI runs in an empty temporary directory with
project MCP servers, project settings and session persistence disabled. It
returns a JSON parameter *diff*, which is schema-validated and clamped to slider
ranges before being applied. The sliders visibly move, and one undo reverts the
whole suggestion.

CLI output is treated strictly as data — parsed, validated, clamped, never
executed.

## Testing

- **pytest (226 tests)** — API routes, catalog pairing, cache behavior, XMP
  round-trips, crop/orientation, parameter validation, mocked chat parsing,
  recipes, ratings, safe export destinations and the export writer.
- **vitest (170 tests)** — edit-state immutability, undo/redo, crop/rotation/
  straighten geometry, tiled-export placement, recipe/export selection and tone
  analysis.

The automated suite does not currently launch a real browser or execute the
GLSL on a physical GPU, and its image fixtures are synthetic JPEGs rather than
committed RAW files. Shader source contracts, decode boundaries and render
geometry have unit coverage, while real RAW decoding and final visual output
are still verified manually on the target machine.
