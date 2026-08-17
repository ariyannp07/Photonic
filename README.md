# Photonic

A local RAW photo editor with a real-time GPU preview. darktable's editing model
underneath — your RAW is never modified, edits live in sidecars, revert anytime —
with plain-language sliders, recipe previews rendered on your own photo, and a
chat box that moves the sliders for you.

Runs entirely on your machine. Nothing is uploaded anywhere.

## Start it

```bash
./photonic ~/Pictures/Summer26Trip/Istanbul/Remainder
```

That is the whole thing: it builds the interface if needed, serves it and the
API from one process, opens your browser, and remembers the folder so next time
`./photonic` on its own is enough.

Running the interface from a separate dev server also works, but is slower in a
way that matters: it adds a proxy hop and competes for the handful of
connections a browser allows per origin.

## Using it

**Pick a look, then tune it.** The recipe tiles at the top right are your actual
photo rendered under each recipe, plus your camera's own JPEG for reference.
Click one to load it, then adjust. `Save current…` turns whatever you have into
a new recipe.

**Sliders.** Grouped Light / Colour / Presence, with the tone curve, colour
mixer, grading and effects folded away underneath. Double-click any slider to
reset it.

**Masks** are the part global sliders cannot do — brightening a face without
flattening the room behind it, or holding a sky down while the foreground opens
up. Add a Radial, Graduated, **Outline** or Brightness mask, place it on the
photo, and it gets its own set of adjustments. An Outline is traced: select it
and click round the thing you want, so the mask follows the actual shape instead
of catching the wall behind it. "Limit by brightness" restricts a mask to a tonal range, so
*brighten her, not the lamp behind her* is one drag plus one slider.

**Rotate and straighten** are two different repairs and Photonic keeps them
apart. `]` and `[` turn the photo a quarter at a time — a pure transpose, not
one pixel lost, for a frame that is simply the wrong way up. Turning carries any
crop you already placed round with it rather than resetting it.

**Straightening** is the other one: for a horizon a degree or two off. Press `C`
and two rails appear on the picture itself — one along the bottom, one up the
right side. Drag either; both move the same angle, so you use whichever
reference the photograph gives you, a sea horizon or the edge of a building.
The rule is that the edge you grab follows your finger. Pull the bottom rail
right and the bottom of the frame goes right; pull the side rail down and the
right edge goes down.

They are geared for the job — a 10px nudge is about a sixth of a degree — and
the guides thicken to an eighth-grid while you drag, so there is always a line
near the horizon to judge against. Double-click either rail to go back to level.

Straightening resamples, and the crop shrinks to keep the corners inside the
picture. That shrink is **reversible**: every angle is fitted against the
framing you actually asked for, not against the last frame of the drag, so
sweeping out to 10° and back to level returns the whole frame rather than
leaving you quietly cropped to 65%.

**Crop** uses the sensor, not a resize. Press `C`, drag the rectangle, pick an
aspect if you want one, straighten with the slider. The panel shows the true
output resolution as you drag, because that is the point: on a 40MP frame you
can take a third of the width and still export 4.6 MP of real detail. Every
output pixel comes from a sensor pixel — the crop happens after the
full-resolution render, so nothing is upscaled and nothing is resampled unless
you straighten. Cropped exports are also quicker, since tiles outside the crop
are never rendered.

**Chat.** Describe what you want — "brighten her face without lifting the
background", "warm the lamps only". It sees the photo as it currently looks
*and the masks already on it*, so it can work mask by mask: create one, refine
one you already have ("cooler still"), or remove one. You see exactly what moved
and one Undo takes back the whole suggestion.

The prompts offered under the box are about *this* frame, not a fixed list:
they name the masks actually on the photo, and they read the photo's own
histogram, so a blown-out group shot offers to hold the highlights back while a
dark doorway offers to open the shadows. They change as you edit — lift the
exposure and the "too dark" line stops being offered.

Under the chat is a **Notes** box for that photo — what the picture is, how it
should feel, what you have already tried. It is sent with every request for that
photo and kept between sessions, and the assistant writes there too. Each mask
also has its own note, so five radials do not become five mysteries.

**Copy a look across the shoot.** `Copy look →` applies the current photo's
look to **every photo the filter is showing**, after a confirmation. To be
selective, tick the checkbox on the thumbnails you want first (or Cmd-click
them) and the button switches to just those.

Each photo gets the look with its exposure rebalanced to its own histogram, so
the same +0.4 EV that flattered one frame doesn't blow out the next.

**Before** and **vs Camera** are both toggles. Before shows the photo without
your adjustments; vs Camera shows the camera's own JPEG, the whole frame rather
than half of it — half tells you where two renderings differ, which is not the
question you are asking. If you decide the camera had it right, **✓ Keep this**
rebuilds the photo on that JPEG: the adjustments come off, because the camera
already applied its own and you would otherwise be developing it twice. Your
crop survives, and one undo takes it back.

Holding `\` still gives a momentary peek at the original without changing any
toggle.

**Rate as you go.** Press `1`–`5` for stars, `P` to pick, `X` to reject, `0` to
clear. Ratings show on the filmstrip, and the filter bar underneath narrows it
to Picked / Rated / Edited / Rejected — arrow keys then step through only what
is showing, so a second pass over your picks is quick. Nothing is ever deleted;
`reject` is a marker.

Ratings are stored in the standard `xmp:Rating` field, so other XMP-aware tools
read them as ratings rather than as Photonic's private data.

**Export** writes full-resolution JPEGs with all camera EXIF preserved, and
existing files are never overwritten — a second export becomes `-1`, `-2`.

For the end of a shoot, the Export panel does the whole batch in one go: choose
**This photo**, **Selected**, **Picked ✓**, **★★★+**, **★★★★+** or
**Everything**, name a destination folder, and leave it. Rejected frames are
excluded from the star and Everything scopes, though an explicit selection still
wins. Progress is per photo, and a frame that fails is collected and reported at
the end rather than stopping the run.

Tick **Separate by rating** and the run is filed as you go — `Exported/5 stars`,
`Exported/4 stars`, down to `Exported/Unrated`. The panel lists the folders it
is about to create before you commit an hour to it. The folder names sort in
that order in Finder, and the destination may be one level deep at most;
anything that would reach outside your photo folder is refused.

JPEG at quality 0.95, which is where the curve flattens — past it the file grows
faster than the picture improves.

### Keys

| | |
|---|---|
| `\` (hold) | See the original |
| `1`–`5` / `0` | Rate / clear rating |
| `P` / `X` | Pick / reject |
| `C` | Crop mode |
| `]` / `[` | Rotate right / left (90°, lossless) |
| `←` `→` | Previous / next photo |
| `⌘Z` / `⇧⌘Z` | Undo / redo |
| Double-click a slider | Reset it |
| Cmd-click a thumbnail | Add to selection |

## Your files

Photonic never modifies your RAW or your camera JPEG. Edits are saved
automatically as XMP sidecars under `.photonic/edits/`:

```
Remainder/
  DSCF0452.RAF            ← untouched
  DSCF0452.JPG            ← untouched
  DSCF0452.RAF.xmp        ← darktable's sidecar, untouched
  .photonic/edits/        ← Photonic's edits and ratings live here
  .photonic/proxies/      ← decode cache, ~30 MB/photo, safe to delete
  Exported/               ← your finished JPEGs
```

Photonic deliberately does **not** write darktable-format XMP. darktable stores
module settings as version-specific packed binary blobs, and a partial
reimplementation would silently corrupt real edits. The two tools coexist
without touching each other's work — but they also can't read each other's
edits.

Deleting `.photonic/` reverts every photo to untouched.

## Speed

Measured on an M2 with a 40MP Fujifilm RAF:

| | |
|---|---|
| Open a photo, first time ever | ~2.4 s |
| Open any cached photo | **~40 ms** |
| Move a slider | ~2 ms (GPU, every frame) |
| Chat suggestion | ~12 s |
| Export one photo | ~35 s |

Opening a photo is dominated by the RAW decode, which cannot be made much
faster — so Photonic pays it **once per photo, ever**. Each decode is written to
a disk cache, and on opening a folder the rest of it is decoded in the
background; the filmstrip reports which frames are on screen so those go first.
A progress chip in the title bar shows how far along that is.

A 111-image folder takes about two minutes to warm completely, after which any
photo opens in ~40 ms **in any order**, including after restarting Photonic.
While a first-time decode is running, the filmstrip thumbnail stands in so the
switch never shows a blank frame.

The cache costs disk — roughly 30 MB per photo, so ~3.4 GB for 111 frames. It
lives in `.photonic/proxies/` and is safe to delete at any time; the folder still
works without it, just with a decode the first time each photo is seen again.

```bash
curl -X DELETE http://127.0.0.1:8765/api/cache
```

## Tests

```bash
cd backend && ../.venv/bin/python -m pytest ../tests
```

```bash
cd frontend && npm test
```

## Known gaps

- **Brush masks** are wired through the shader and the data model but have no
  painting UI yet. Radial and Graduated masks work fully.
- **Crop edge handles.** Corners and whole-rectangle dragging work; there are no
  midpoint edge handles yet.
- **Preview vs export sharpening.** Both decode the full frame; the preview
  uses LibRaw's cheapest interpolation and downscales to 2400px, the export
  uses AHD at full size. Averaging ~10 sensor pixels into each preview pixel
  hides almost all of the difference — measured at about 2 levels out of 255
  against the export's own rendering — but the two are not bit-identical.
  Zooming past 100% magnifies the 2400px proxy, so fine detail goes soft there;
  the exported file is unaffected.
- **Chat costs usage.** Each request is one Opus call against your Claude Code
  subscription. MCP servers and project settings are disabled for the call,
  which roughly halves the tokens a default invocation would use.
