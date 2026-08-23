"""RAW decoding to linear scene-referred float.

Two decode paths share one set of colour settings so the proxy and the export
agree on tone and colour:

  * `decode_proxy`  — full demosaic, downscaled to 2400px. ~2.4 s on a 40 MP RAF.
  * `decode_full`   — full AHD demosaic. ~16.5 s, used only at export time.

Both return linear (gamma 1.0) data with camera white balance applied and
auto-brightening disabled, which preserves the highlight headroom that makes
bright, airy renderings hold together instead of clipping.

The proxy used to ask LibRaw for `half_size`, which on this sensor was a false
economy. The X-T50 is X-Trans: a 6x6 colour filter, not a Bayer quad, so
"half size" is not a clean 2x2 bin but a crude approximation of one, and the
result reached 2400px having averaged only ~1.6 sensor pixels per output
pixel. It looked soft and grainy next to what the file actually holds.
Decoding in full and letting the Lanczos downscale average ~10 sensor pixels
per output pixel costs about half a second — once per photo, then cached
forever — and makes the preview look like the export instead of like a
thumbnail.
"""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import rawpy
from PIL import Image, ImageOps

# Long-edge size of the editing proxy. 2400px is sharp enough to judge an edit
# on a retina display while keeping the GPU texture at ~30 MB.
PROXY_LONG_EDGE = 2400

_COMMON_KWARGS = dict(
    output_bps=16,
    no_auto_bright=True,
    use_camera_wb=True,
    gamma=(1, 1),
    output_color=rawpy.ColorSpace.sRGB,
)


class DecodeError(Exception):
    """Raised when a file cannot be decoded."""


def _to_linear_rgba(rgb16: np.ndarray) -> np.ndarray:
    """uint16 linear RGB -> float16 linear RGBA in [0,1], alpha = 1.

    RGBA rather than RGB because 4-channel uploads avoid row-alignment
    surprises across GL drivers. float16 because its precision is finest near
    zero, which is exactly where linear data needs it once sRGB encoding
    stretches the shadows back out.
    """
    rgb = rgb16.astype(np.float32) / 65535.0
    alpha = np.ones((*rgb.shape[:2], 1), dtype=np.float32)
    return np.concatenate([rgb, alpha], axis=2).astype(np.float16)


def _resize_linear(rgb: np.ndarray, long_edge: int) -> np.ndarray:
    """Lanczos-downscale float32 HxWx3, per channel.

    Resizing happens in linear light, which is correct but unusual: most
    resizers work on gamma-encoded data and darken fine detail slightly.
    """
    height, width = rgb.shape[:2]
    scale = long_edge / max(height, width)
    if scale >= 1.0:
        return rgb

    target = (max(1, round(width * scale)), max(1, round(height * scale)))
    channels = [
        np.asarray(Image.fromarray(rgb[:, :, c], mode="F").resize(target, Image.LANCZOS))
        for c in range(rgb.shape[2])
    ]
    return np.stack(channels, axis=2)


def _downscale_u16(rgb16: np.ndarray, long_edge: int) -> np.ndarray:
    """Lanczos-downscale uint16 linear RGB to float32, one channel at a time.

    Converting a whole 40MP frame to float32 up front costs half a gigabyte per
    decode, and the background warmer runs two of these at once. Per channel it
    is a third of that at any moment.
    """
    height, width = rgb16.shape[:2]
    scale = long_edge / max(height, width)
    if scale >= 1.0:
        return rgb16.astype(np.float32) / 65535.0

    target = (max(1, round(width * scale)), max(1, round(height * scale)))
    channels = [
        np.asarray(
            Image.fromarray(rgb16[:, :, c].astype(np.float32) / 65535.0, mode="F").resize(
                target, Image.LANCZOS
            )
        )
        for c in range(rgb16.shape[2])
    ]
    return np.stack(channels, axis=2)


def _is_raw(path: Path) -> bool:
    return path.suffix.lower() not in {".jpg", ".jpeg"}


def _decode_jpeg_linear(path: Path) -> np.ndarray:
    """Load a JPEG and linearise it, so JPEG-sourced edits run the same shader.

    Inverse sRGB transfer, not a plain 2.2 power, so mid-greys land where the
    RAW path puts them. Orientation is applied here because PIL leaves it in a
    tag, unlike LibRaw which rotates the pixels.
    """
    with Image.open(path) as img:
        srgb = np.asarray(ImageOps.exif_transpose(img).convert("RGB"), dtype=np.float32) / 255.0
    linear = np.where(
        srgb <= 0.04045,
        srgb / 12.92,
        np.power((srgb + 0.055) / 1.055, 2.4),
    )
    return linear.astype(np.float32)


def decode_proxy(path: Path, long_edge: int = PROXY_LONG_EDGE) -> np.ndarray:
    """Decode to a linear float16 RGBA proxy, long edge `long_edge`."""
    try:
        if not _is_raw(path):
            linear = _resize_linear(_decode_jpeg_linear(path), long_edge)
            return _to_linear_rgba(np.clip(linear * 65535.0, 0, 65535).astype(np.uint16))

        with rawpy.imread(str(path)) as raw:
            # Full frame, cheapest interpolation. The downscale that follows
            # averages roughly ten sensor pixels into each proxy pixel, which
            # hides the difference between this and the export's AHD while
            # costing a tenth of the time — but only because it is given the
            # whole frame to average.
            rgb16 = raw.postprocess(
                demosaic_algorithm=rawpy.DemosaicAlgorithm.LINEAR,
                **_COMMON_KWARGS,
            )
    except (rawpy.LibRawError, OSError, ValueError) as exc:
        raise DecodeError(f"could not decode {path.name}: {exc}") from exc

    linear = _downscale_u16(rgb16, long_edge)
    alpha = np.ones((*linear.shape[:2], 1), dtype=np.float32)
    return np.concatenate([linear, alpha], axis=2).astype(np.float16)


def decode_full(path: Path) -> np.ndarray:
    """Decode at full resolution for export. Slow; callers should cache."""
    try:
        if not _is_raw(path):
            linear = _decode_jpeg_linear(path)
            alpha = np.ones((*linear.shape[:2], 1), dtype=np.float32)
            return np.concatenate([linear, alpha], axis=2).astype(np.float16)

        with rawpy.imread(str(path)) as raw:
            rgb16 = raw.postprocess(
                demosaic_algorithm=rawpy.DemosaicAlgorithm.AHD,
                **_COMMON_KWARGS,
            )
    except (rawpy.LibRawError, OSError, ValueError) as exc:
        raise DecodeError(f"could not decode {path.name}: {exc}") from exc

    return _to_linear_rgba(rgb16)


def source_dimensions(path: Path) -> tuple[int, int]:
    """Final pixel dimensions without decoding the image.

    Reads only the RAW header (~10 ms) rather than the ~17 s a full decode
    costs, so the UI can show a crop's true output resolution immediately.
    """
    try:
        if not _is_raw(path):
            with Image.open(path) as image:
                transposed = ImageOps.exif_transpose(image)
                return transposed.width, transposed.height

        with rawpy.imread(str(path)) as raw:
            sizes = raw.sizes
            width, height = sizes.iwidth, sizes.iheight
            # Flip codes 5 and 6 are the 90-degree rotations, which swap the
            # output dimensions relative to the sensor.
            if sizes.flip in (5, 6):
                width, height = height, width
            return width, height
    except (rawpy.LibRawError, OSError, ValueError) as exc:
        raise DecodeError(f"could not read dimensions for {path.name}: {exc}") from exc


def extract_thumbnail(path: Path, max_edge: int = 400) -> bytes:
    """Return JPEG bytes for the filmstrip.

    Uses the RAW's embedded preview, which is effectively free (~10 ms) versus
    a full decode.
    """
    try:
        if _is_raw(path):
            with rawpy.imread(str(path)) as raw:
                thumb = raw.extract_thumb()
            if thumb.format is rawpy.ThumbFormat.JPEG:
                source = Image.open(io.BytesIO(thumb.data))
            else:
                source = Image.fromarray(thumb.data)
        else:
            source = Image.open(path)

        with source:
            # LibRaw rotates during postprocess, but PIL does not: it hands back
            # sensor-orientation pixels with the rotation left in an EXIF tag.
            # Re-saving drops that tag, so a portrait frame would come back
            # landscape while the proxy beside it is upright.
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.thumbnail((max_edge, max_edge), Image.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, format="JPEG", quality=82)
            return buffer.getvalue()
    except (rawpy.LibRawError, OSError, ValueError) as exc:
        raise DecodeError(f"could not read thumbnail for {path.name}: {exc}") from exc
