# Photonic

A RAW photo editor that runs on your own machine. darktable's editing model
underneath — your RAW is never modified, edits live in sidecar files, revert any
time — with plain-language sliders, one-click looks previewed on your actual
photo, and a chat box that moves the sliders for you.

Nothing is uploaded. No account, no cloud, no subscription required to edit.
Your photos never leave the computer they are on.

```
./setup.sh                          # once
./photonic ~/Pictures/YourPhotos    # every time after
```

---

## What it does

- **Real-time editing.** Every slider redraws the whole photo on your GPU in a
  couple of milliseconds. No waiting, no preview lag.
- **Looks, previewed on your photo.** The thumbnails at the top right are
  *your* picture under each look, next to your camera's own JPEG for reference.
- **Local adjustments.** Brighten a face without flattening the room behind it.
  Trace an outline around anything and adjust only that.
- **Chat.** Describe what you want — "warm the lamps only, don't let them blow
  out" — and it moves the sliders, showing you exactly what changed.
- **Crop that uses the sensor.** On a 40MP frame you can take a third of the
  width and still export 4.6MP of real detail. Nothing is upscaled.
- **Rate as you go**, then export the keepers in one unattended run, filed into
  folders by star rating.

## What you need

| | |
|---|---|
| **macOS or Linux** | Windows works under WSL2; untested otherwise |
| **Python 3.11+** | [python.org/downloads](https://www.python.org/downloads/) |
| **Node.js 20+** | [nodejs.org](https://nodejs.org) — used once, to build the interface |
| **A browser** | Chrome, Safari, Firefox or Edge, updated in the last couple of years (it needs WebGL2) |
| **Claude Code CLI** | *Optional* — only the chat box needs it. See [Chat](#chat-optional). |

## Setting it up

Open Terminal and run these four lines. Copy them one at a time.

```bash
git clone https://github.com/ariyannp07/Photonic.git
cd Photonic
./setup.sh
./photonic ~/Pictures/YourPhotos
```

`setup.sh` checks you have the right versions, installs everything **inside this
folder**, and builds the interface. It touches nothing else on your system, and
deleting the folder removes every trace. Expect a few minutes the first time.

Your browser opens on its own. Next time, `./photonic` with no folder reopens
whatever you had last.

**If setup fails**, it tells you what to do. The one that catches people out is
`rawpy`, which needs LibRaw:

```bash
brew install libraw          # macOS
sudo apt install libraw-dev  # Ubuntu/Debian
```

Then run `./setup.sh` again.

## Chat (optional)

The chat box is the only part that talks to anything outside your machine, and
it is entirely optional — every slider, mask, crop and export works without it.

It works by shelling out to the **Claude Code CLI** that you install and log
into yourself. Photonic never sees your credentials and has no API key of its
own. It sends one image — the photo you are looking at, at preview size — and
gets back a list of slider values.

### Use your Claude subscription (no API key, no per-token billing)

If you already pay for Claude Pro or Max, this is the option you want. The
requests come out of the subscription you already have.

```bash
npm install -g @anthropic-ai/claude-code
claude auth login
```

That opens a browser and signs you in to your Anthropic account. Start
Photonic and the chat box works.

### Use an API key instead (pay per token)

If you would rather bill against the API — or you have no subscription — set
the environment variable and the CLI uses it automatically:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

Add that line to your `~/.zshrc` (or `~/.bashrc`) to make it stick.

### Which one am I actually using?

Ask the CLI directly:

```bash
claude auth status
```

It prints JSON. Two fields answer the question:

| Field | Subscription | API key |
|---|---|---|
| `authMethod` | `claude.ai` | `apiKey` |
| `subscriptionType` | `pro` or `max` | absent |

**An API key wins if one is set.** If `ANTHROPIC_API_KEY` exists in your
environment, the CLI bills the API even when you are also logged in with a
subscription — a quiet way to run up a bill you did not expect:

```bash
echo $ANTHROPIC_API_KEY     # prints nothing → you are on the subscription
unset ANTHROPIC_API_KEY     # drop back to the subscription for this shell
```

### What a request costs

Each chat message is **one call to Claude Opus** carrying one preview-sized
image. Photonic keeps it lean deliberately: the CLI runs in an empty temporary
directory with MCP servers and project settings switched off, which costs
roughly half what a default invocation would.

To use a cheaper model, set:

```bash
export PHOTONIC_VISION_MODEL=sonnet
```

If the CLI is missing or not logged in, the chat box says so and everything
else carries on working.

## Using it

**Pick a look, then tune it.** The tiles at the top right are your photo under
each look. Click one to load it, then adjust. `Save current…` turns whatever
you have into a new look you can reuse.

**Sliders** are grouped Light / Colour / Presence, with the tone curve, colour
mixer, grading and effects folded away underneath. Double-click any slider to
reset it.

**Masks** do what global sliders cannot. Add a Radial, Graduated, **Outline** or
Brightness mask, place it on the photo, and it gets its own set of adjustments.
An Outline is traced — click around the thing you want and the mask follows its
actual shape instead of catching the wall behind it. "Limit by brightness"
restricts a mask to a tonal range, so *brighten her, not the lamp behind her* is
one drag plus one slider.

**Rotate and straighten** are separate repairs. `]` and `[` turn the photo a
quarter at a time — a pure transpose, not one pixel lost. For a crooked horizon,
press `C` and drag either of the two rails that appear on the picture: one along
the bottom, one up the right side. Both move the same angle, so you use
whichever reference the photograph gives you — a sea horizon or the edge of a
building. The rule is that the edge you grab follows your finger.

**Crop** uses the sensor, not a resize. Press `C`, drag the rectangle, pick an
aspect if you want one. The panel shows the true output resolution as you drag,
because that is the whole argument for cropping a big frame. Every output pixel
comes from a sensor pixel.

**Chat.** Describe what you want. It sees the photo as it currently looks *and
the masks already on it*, so it can work mask by mask: create one, refine one
you have ("cooler still"), or remove one. One Undo takes back the whole
suggestion. Underneath is a **Notes** box for that photo, kept between sessions
and sent with every request.

**Copy a look across the shoot.** `Copy look →` applies the current photo's look
to every photo the filter is showing. Tick thumbnails first to be selective.
Each photo gets the look with its exposure rebalanced to its own histogram, so
the same +0.4 EV that flattered one frame doesn't blow out the next.

**Rate as you go.** `1`–`5` for stars, `P` to pick, `X` to reject, `0` to clear.
The filter bar narrows the filmstrip to Picked / Rated / Edited / Rejected, and
the arrow keys then step through only what is showing. Nothing is ever deleted;
`reject` is only a marker.

**Export** writes full-resolution JPEGs at quality 0.95 with all camera EXIF
preserved, and never overwrites an existing file. Choose a scope — this photo,
your ticks, picks, ★★★+, or everything — name a folder, and leave it. Tick
**Separate by rating** and the run is filed as it goes into `5 stars`,
`4 stars`, … `Unrated`, best first, so the folder you care about is finished and
uploadable while the rest is still rendering.

### Keys

| | |
|---|---|
| `\` (hold) | See the original |
| `1`–`5` / `0` | Rate / clear rating |
| `P` / `X` | Pick / reject |
| `C` | Crop, rotate and straighten |
| `]` / `[` | Rotate right / left (90°, lossless) |
| `←` `→` | Previous / next photo |
| `⌘Z` / `⇧⌘Z` | Undo / redo |
| Double-click a slider | Reset it |
| Cmd-click a thumbnail | Add to selection |

## Your files

Photonic never modifies your RAW or your camera JPEG. Edits are saved
automatically as XMP sidecars under `.photonic/`:

```
YourPhotos/
  DSCF0452.RAF            ← untouched
  DSCF0452.JPG            ← untouched
  DSCF0452.RAF.xmp        ← darktable's sidecar, untouched
  .photonic/edits/        ← Photonic's edits and ratings live here
  .photonic/proxies/      ← decode cache, ~30 MB/photo, safe to delete
  Exported/               ← your finished JPEGs
```

Deleting `.photonic/` reverts every photo to untouched.

Ratings are written to the standard `xmp:Rating` field, so other XMP-aware
tools read them as ratings rather than as Photonic's private data. Render
settings are Photonic's own JSON — deliberately **not** darktable's format,
because darktable stores modules as version-specific binary blobs and a partial
reimplementation would silently corrupt real edits. The two tools coexist
without touching each other's work, but cannot read each other's edits.

## Speed

Measured on an M2 with a 40MP Fujifilm RAF:

| | |
|---|---|
| Open a photo, first time ever | ~2.4 s |
| Open any cached photo | **~40 ms** |
| Move a slider | ~2 ms (GPU, every frame) |
| Chat suggestion | ~12 s |
| Export one photo | ~21 s |

Opening a photo is dominated by the RAW decode, which cannot be made much
faster — so Photonic pays it **once per photo, ever**. Each decode is cached to
disk, and on opening a folder the rest is decoded in the background, nearest
first. After that, any photo opens in ~40 ms in any order, including after a
restart.

The cache costs roughly 30 MB per photo. It lives in `.photonic/proxies/` and is
safe to delete at any time.

## Running the tests

```bash
cd backend && ../.venv/bin/python -m pytest ../tests    # 222 tests
cd frontend && npm test                                 # 170 tests
```

## How it works

One GPU pipeline renders both the preview and the export, so what you see is
what you get. Four fragment-shader passes — point operations, two blur passes,
then a finish pass for sharpening, grain and vignette — run over a linear
scene-referred float16 copy of the photo.

The preview works on a 2400px proxy decoded once and cached. Export re-renders
the same shader over the full-resolution image in 1024px tiles with a 128px
halo, so neighbourhood effects match at the seams, then crops out of the
finished full-size frame.

More detail in [docs/DESIGN.md](docs/DESIGN.md).

## Known gaps

- **Brush masks** are wired through the shader and the data model but have no
  painting UI yet. Radial, Graduated and Outline masks work fully.
- **Crop edge handles.** Corners and whole-rectangle dragging work; there are no
  midpoint edge handles.
- **Zooming past 100%** magnifies the 2400px proxy, so fine detail goes soft on
  screen. The exported file is unaffected.
- **Tested against Fujifilm X-Trans** (X-T50) and generic Bayer sensors. Other
  cameras should work through LibRaw but have not been tried.

## Licence

MIT — see [LICENSE](LICENSE).
