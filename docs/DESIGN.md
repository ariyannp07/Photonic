# Photonic — Design

A local, non-destructive RAW photo editor. darktable's editing model underneath,
a Lightroom-style surface on top, plus an in-app chat that moves the sliders for you.

Built for Fujifilm X-T50 RAF files (40MP X-Trans), but format-agnostic via LibRaw.

## Principles

1. **The original is never modified.** Edits live in XMP sidecars beside the file.
2. **One renderer.** The preview you tune and the file you export run the *same*
   GLSL. WYSIWYG is guaranteed by construction, not by discipline.
3. **Your eye stays in the loop.** Chat proposes visible slider moves you can undo;
   it never silently finishes a photo for you.
4. **Local editing is first-class.** Global sliders alone cannot produce an
   editorial result. Masks are core, not an afterthought.

## Performance budget

Measured on the target machine (Apple M2, 16 GB) with a 40MP RAF:

| Operation | Measured | Role |
|---|---|---|
| Embedded JPEG thumbnail | 0.01 s | Filmstrip |
| Half-size linear decode → 2400px proxy | 1.29 s | Open an image |
| Slider drag (GPU) | ~2 ms | Real-time editing |
| Full-res AHD decode | 16.5 s | Export only |

## Architecture

```
┌─ Browser ──────────────────────────────────┐
│  React UI ──▶ EditState (immutable)        │
│                    │                        │
│                    ▼                        │
│           WebGL2 Renderer  ◀── proxy tex    │
│           (3-pass GLSL)                     │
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
3. Highlight rolloff (soft exponential shoulder, so lifted exposure compresses
   toward white rather than clipping flat)

*Display domain (sRGB-encoded)*
4. Tone regions: highlights, shadows, whites, blacks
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

Masks are evaluated inside pass 1: the point-op chain is a pure function
`adjust(rgb, params)`, so each mask re-evaluates it with modified params and
blends by mask weight. Mask geometry is stored in **normalized image
coordinates**, so the identical shader runs at full resolution during export
with no change.

### Export

Full-res linear decode is cached server-side and served as **1024px tiles with a
128px halo** (the halo feeds the neighbourhood-dependent blur/sharpen passes).
128 rather than 64 because clarity's blur reaches ~32px on the 2400px proxy,
which scales to ~103px on a 40MP frame — a 64px halo would have shown a visible
grid in the exported file.
The browser renders each tile through the same shader, assembles a full-size
canvas, and encodes JPEG q95. The backend writes it to `Exported/` and copies
EXIF from the camera JPEG.

Tiling is unconditional. A single 40MP RGBA16F texture is 321 MB, which is too
tight alongside browser overhead on a 16 GB unified-memory machine.

### Known limitation

The proxy uses half-size linear demosaic; export uses full AHD. Fine detail and
sharpening therefore render slightly differently between preview and final —
the same tradeoff darktable's own preview makes. Tone and colour are identical.
Sharpen/denoise radii scale with resolution to keep the two close.

## Storage

```
<photo folder>/
  DSCF0452.RAF                      ← source, never modified
  DSCF0452.JPG                      ← camera JPEG, reference only
  DSCF0452.RAF.xmp                  ← darktable's sidecar, NEVER touched
  .photonic/
    edits/DSCF0452.RAF.xmp          ← Photonic's sidecar (own namespace)
    proxies/<sha1>.f16              ← content-hashed proxy cache
    thumbs/<sha1>.jpg
    recipes/*.json
  Exported/
    DSCF0452.jpg                    ← full-res output, EXIF preserved
```

Photonic writes valid XMP under its own `photonic:` namespace, in its own
subdirectory. It deliberately does **not** attempt darktable-compatible XMP:
darktable encodes module parameters as version-specific packed binary blobs, and
a partial reimplementation would silently corrupt real edits.

## Chat

The backend invokes the locally authenticated `claude` CLI in headless mode
(`claude -p --output-format json`) with a 512px preview and the current
parameters. It returns a JSON parameter *diff*, which is schema-validated and
clamped to slider ranges before being applied. The sliders visibly move, and one
undo reverts the whole suggestion.

CLI output is treated strictly as data — parsed, validated, clamped, never
executed.

## Testing

- **pytest** — catalog pairing, proxy cache hashing, XMP round-trip, parameter
  validation and clamping, chat response parsing (CLI mocked), export writer.
- **vitest** — edit-state immutability, undo/redo, recipe application,
  exposure-matching maths.
- **Playwright** — real Chromium WebGL. Renders a synthetic gradient through the
  actual pipeline and asserts output pixels against golden values, so the shader
  itself is covered rather than only the UI around it.
