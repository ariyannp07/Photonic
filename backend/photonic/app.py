"""HTTP API.

Routes stay thin: they resolve an image ID through the catalog, call into a
module, and serialise. Pixel data moves as raw little-endian float16 RGBA with
dimensions in headers, which avoids an encode/decode round trip on every image
open and hands the browser something it can upload straight to a GL texture.
"""

from __future__ import annotations

import io
import json
import logging
import re
import tempfile
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, ValidationError

from . import edits_store, export_writer, recipes, vision
from .catalog import ImageEntry, UnsafeDestination, export_dir
from .image_cache import cached_thumbnail, clear_disk_cache, disk_cache_size, file_key
from .raw_decode import DecodeError, extract_thumbnail, source_dimensions
from .schemas import MAX_RATING, Edit, PhotoFlag, Recipe, Sidecar
from .state import AppState
from .warming import build_warmer

logger = logging.getLogger(__name__)

# Tiles carry a halo so neighbourhood operations (blur, clarity, sharpen) have
# real pixels to read at the seams instead of clamped edges, which would
# otherwise show up as a visible grid in the exported file.
#
# The halo must exceed the widest neighbourhood any pass reads. Clarity is the
# widest: ~32px at the 2400px proxy, which scales to ~103px on a 40MP frame.
# 128 clears that with room to spare.
TILE_SIZE = 1024
TILE_HALO = 128

SOOC_DISPLAY_LONG_EDGE = 2400


def _pixel_response(array: np.ndarray, cache_key: str | None = None) -> Response:
    contiguous = np.ascontiguousarray(array, dtype=np.float16)
    height, width = contiguous.shape[:2]
    headers = {
        "X-Width": str(width),
        "X-Height": str(height),
    }

    if cache_key is None:
        headers["Cache-Control"] = "no-store"
    else:
        # A proxy is 30 MB and derived from a file that never changes; the key
        # already folds in mtime and size. Letting the browser keep it means
        # revisiting a photo costs no transfer at all, which matters because
        # that transfer otherwise competes with the filmstrip for the handful
        # of connections a browser allows per origin.
        headers["Cache-Control"] = "private, max-age=604800"
        headers["ETag"] = f'"{cache_key}"'

    return Response(
        content=contiguous.tobytes(),
        media_type="application/octet-stream",
        headers=headers,
    )


class ExportRequest(BaseModel):
    overwrite: bool = False


class ChatResponse(BaseModel):
    changes: dict[str, float]
    explanation: str
    edit: Edit
    notes: str = ""
    mask_summary: list[str] = Field(default_factory=list)


class NotesRequest(BaseModel):
    notes: str = Field(default="", max_length=4000)


class ImageSummary(BaseModel):
    id: str
    has_raw: bool
    has_jpeg: bool
    edited: bool
    rating: int = 0
    flag: str = "none"


class RatingRequest(BaseModel):
    rating: int | None = Field(default=None, ge=0, le=MAX_RATING)
    flag: PhotoFlag | None = None


class PrioritiseRequest(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=500)


class CopyLookRequest(BaseModel):
    source_id: str
    target_ids: list[str] = Field(max_length=500)
    match_exposure: bool = True


def create_app(
    folder: Path,
    frontend_dist: Path | None = None,
    warm_on_start: bool = True,
    export_root: Path | None = None,
    auto_export: bool = False,
) -> FastAPI:
    state = AppState(folder)
    # Where finished JPEGs are written. Defaults to the photo folder; a
    # different root is set by whoever launches the server, never by the
    # browser, so the destination arriving over HTTP is still confined — it is
    # just confined to a place the operator chose. That is what lets exports
    # sit beside a folder of originals instead of inside it.
    exports_root = (export_root or folder).expanduser().resolve()
    exports_root.mkdir(parents=True, exist_ok=True)
    app = FastAPI(title="Photonic", version="0.1.0")

    warmer = build_warmer(folder, state)
    if warm_on_start:
        warmer.start()
        warmer.refresh()

    def require_entry(image_id: str) -> ImageEntry:
        entry = state.entry(image_id)
        if entry is None:
            raise HTTPException(status_code=404, detail=f"no such image: {image_id}")
        return entry

    def median_luminance(entry: ImageEntry) -> float:
        """Median luminance of the unedited proxy, sampled on a coarse grid."""
        proxy = state.proxy(entry)
        sample = proxy[::4, ::4, :3].astype(np.float32)
        luminance = sample @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        return float(np.median(luminance))

    # ---------------------------------------------------------------- catalog

    @app.get("/api/config")
    def get_config() -> dict:
        return {
            "folder": str(state.folder),
            "count": len(state.entries),
            "tileSize": TILE_SIZE,
            "tileHalo": TILE_HALO,
            # Whether the page should start with continuous export switched on.
            # A launch-time choice rather than a browser one, so a session set
            # up to export as it goes does so from the first photo.
            "autoExport": auto_export,
            "exportRoot": str(exports_root),
        }

    @app.get("/api/images", response_model=list[ImageSummary])
    def list_images() -> list[ImageSummary]:
        # One pass over the sidecars rather than one read per image, so the
        # filmstrip stays cheap to refresh after every rating keystroke.
        stored = edits_store.load_all(state.folder)
        neutral = Edit()

        def summarise(entry: ImageEntry) -> ImageSummary:
            sidecar = stored.get(entry.id, Sidecar())
            return ImageSummary(
                id=entry.id,
                has_raw=entry.has_raw,
                has_jpeg=entry.jpeg_path is not None,
                # Rating a photo writes a sidecar too, so presence of a file is
                # not evidence of an edit — compare the parameters themselves.
                edited=sidecar.edit != neutral,
                rating=sidecar.rating,
                flag=sidecar.flag,
            )

        return [summarise(entry) for entry in state.entries]

    @app.post("/api/refresh", response_model=list[ImageSummary])
    def refresh() -> list[ImageSummary]:
        state.refresh()
        return list_images()

    @app.get("/api/thumb/{image_id}")
    def get_thumb(image_id: str) -> Response:
        entry = require_entry(image_id)
        try:
            data = cached_thumbnail(
                state.folder,
                image_id,
                lambda: extract_thumbnail(entry.primary_path),
            )
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return Response(
            content=data,
            media_type="image/jpeg",
            headers={"Cache-Control": "public, max-age=86400"},
        )

    @app.get("/api/sooc/{image_id}")
    def get_camera_jpeg(image_id: str) -> Response:
        """The out-of-camera JPEG, downscaled for the comparison view."""
        entry = require_entry(image_id)
        if entry.jpeg_path is None:
            raise HTTPException(status_code=404, detail="no camera JPEG for this image")

        try:
            with Image.open(entry.jpeg_path) as source:
                # Rotate the pixels rather than trusting the tag to survive the
                # re-encode, so a portrait frame does not come back sideways.
                image = ImageOps.exif_transpose(source).convert("RGB")
                image.thumbnail((SOOC_DISPLAY_LONG_EDGE, SOOC_DISPLAY_LONG_EDGE), Image.LANCZOS)
                buffer = io.BytesIO()
                image.save(buffer, format="JPEG", quality=90)
        except OSError as exc:
            raise HTTPException(status_code=422, detail=f"unreadable JPEG: {exc}") from exc

        return Response(content=buffer.getvalue(), media_type="image/jpeg")

    # ------------------------------------------------------------------ pixels

    @app.get("/api/proxy/{image_id}")
    def get_proxy(
        image_id: str,
        request: Request,
        source: str = Query("raw", pattern="^(raw|jpeg)$"),
    ) -> Response:
        entry = require_entry(image_id)
        path = entry.jpeg_path if (source == "jpeg" and entry.jpeg_path) else entry.primary_path

        try:
            key = file_key(path)
        except OSError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        # Skip the 30 MB body entirely when the browser already has this proxy.
        if request.headers.get("if-none-match") == f'"{key}"':
            return Response(status_code=304, headers={"ETag": f'"{key}"'})

        try:
            return _pixel_response(state.proxy(entry, use_jpeg=source == "jpeg"), cache_key=key)
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/dimensions/{image_id}")
    def get_dimensions(image_id: str) -> dict:
        """Full-resolution pixel dimensions, from the RAW header only.

        The crop panel needs these to report what a crop will actually produce;
        going through the full decode for a pair of integers would cost ~17 s.
        """
        entry = require_entry(image_id)
        try:
            width, height = source_dimensions(entry.primary_path)
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"width": width, "height": height, "megapixels": round(width * height / 1e6, 1)}

    @app.post("/api/prefetch/{image_id}")
    def prefetch(image_id: str) -> dict:
        """Decode one image into the cache without returning its pixels."""
        entry = state.entry(image_id)
        if entry is None:
            return {"cached": False, "reason": "no such image"}
        try:
            state.proxy(entry)
        except DecodeError as exc:
            logger.info("prefetch of %s failed: %s", image_id, exc)
            return {"cached": False, "reason": str(exc)}
        return {"cached": True}

    # ---------------------------------------------------------------- warming

    @app.get("/api/warm")
    def warm_status() -> dict:
        status = warmer.status()
        count, total_bytes = disk_cache_size(state.folder)
        return {
            "total": status.total,
            "ready": status.ready,
            "remaining": status.remaining,
            "running": status.running,
            "cacheFiles": count,
            "cacheBytes": total_bytes,
        }

    @app.post("/api/warm/prioritise")
    def warm_prioritise(request: PrioritiseRequest) -> dict:
        """Push the photos currently on screen to the front of the queue.

        Which frames are visible in the filmstrip is the best available
        prediction of which will be clicked next.
        """
        warmer.prioritise(request.ids)
        return {"queued": len(request.ids)}

    @app.delete("/api/cache")
    def clear_cache() -> dict:
        """Reclaim the proxy cache. Photos still open normally afterwards, just
        with a decode the first time each is seen again."""
        removed = clear_disk_cache(state.folder)
        warmer.refresh()
        return {"removed": removed}

    @app.get("/api/luminance/{image_id}")
    def get_luminance(image_id: str) -> dict:
        """Median luminance of the unedited proxy, used to match exposure when
        copying a look between differently-exposed frames."""
        entry = require_entry(image_id)
        try:
            return {"median": median_luminance(entry)}
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/fullres/{image_id}/info")
    def get_fullres_info(image_id: str, source: str = Query("raw", pattern="^(raw|jpeg)$")) -> dict:
        entry = require_entry(image_id)
        try:
            full = state.full(entry, use_jpeg=source == "jpeg")
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        height, width = full.shape[:2]
        return {
            "width": width,
            "height": height,
            "tileSize": TILE_SIZE,
            "halo": TILE_HALO,
            "cols": (width + TILE_SIZE - 1) // TILE_SIZE,
            "rows": (height + TILE_SIZE - 1) // TILE_SIZE,
        }

    @app.get("/api/fullres/{image_id}/tile")
    def get_fullres_tile(
        image_id: str,
        col: int = Query(ge=0),
        row: int = Query(ge=0),
        source: str = Query("raw", pattern="^(raw|jpeg)$"),
    ) -> Response:
        """One tile plus halo. Headers report where the tile's core sits inside
        the returned block so the browser can crop the halo back off."""
        entry = require_entry(image_id)
        try:
            full = state.full(entry, use_jpeg=source == "jpeg")
        except DecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        height, width = full.shape[:2]
        x0, y0 = col * TILE_SIZE, row * TILE_SIZE
        if x0 >= width or y0 >= height:
            raise HTTPException(status_code=404, detail="tile out of range")

        x1, y1 = min(x0 + TILE_SIZE, width), min(y0 + TILE_SIZE, height)
        hx0, hy0 = max(0, x0 - TILE_HALO), max(0, y0 - TILE_HALO)
        hx1, hy1 = min(width, x1 + TILE_HALO), min(height, y1 + TILE_HALO)

        block = full[hy0:hy1, hx0:hx1]
        response = _pixel_response(block)
        response.headers["X-Core-X"] = str(x0 - hx0)
        response.headers["X-Core-Y"] = str(y0 - hy0)
        response.headers["X-Core-W"] = str(x1 - x0)
        response.headers["X-Core-H"] = str(y1 - y0)
        response.headers["X-Image-W"] = str(width)
        response.headers["X-Image-H"] = str(height)
        return response

    # ------------------------------------------------------------------- edits

    @app.get("/api/edit/{image_id}", response_model=Edit)
    def get_edit(image_id: str) -> Edit:
        require_entry(image_id)
        return edits_store.load_edit(state.folder, image_id)

    @app.put("/api/edit/{image_id}", response_model=Edit)
    def put_edit(image_id: str, edit: Edit) -> Edit:
        entry = require_entry(image_id)
        edits_store.save_edit(state.folder, image_id, edit, entry.primary_path.name)
        return edit

    @app.delete("/api/edit/{image_id}")
    def reset_edit(image_id: str) -> dict:
        require_entry(image_id)
        return {"deleted": edits_store.delete_edit(state.folder, image_id)}

    # ----------------------------------------------------------------- rating

    @app.get("/api/rating/{image_id}")
    def get_rating(image_id: str) -> dict:
        require_entry(image_id)
        sidecar = edits_store.load_sidecar(state.folder, image_id)
        return {"rating": sidecar.rating, "flag": sidecar.flag}

    @app.put("/api/rating/{image_id}")
    def put_rating(image_id: str, request: RatingRequest) -> dict:
        """Set a photo's rating and/or flag, leaving its edit untouched."""
        entry = require_entry(image_id)
        updated = edits_store.save_rating(
            state.folder,
            image_id,
            rating=request.rating,
            flag=request.flag,
            source_name=entry.primary_path.name,
        )
        return {"rating": updated.rating, "flag": updated.flag}

    # ----------------------------------------------------------------- recipes

    @app.get("/api/recipes", response_model=list[Recipe])
    def get_recipes() -> list[Recipe]:
        return recipes.list_recipes(state.folder)

    @app.post("/api/recipes", response_model=Recipe)
    def post_recipe(recipe: Recipe) -> Recipe:
        try:
            recipes.save_user_recipe(state.folder, recipe)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return recipe

    @app.delete("/api/recipes/{recipe_id}")
    def delete_recipe(recipe_id: str) -> dict:
        return {"deleted": recipes.delete_user_recipe(state.folder, recipe_id)}

    @app.post("/api/copy-look")
    def copy_look(request: CopyLookRequest) -> dict:
        """Apply the source image's edit to each target, optionally rebalancing
        exposure per frame so the look transfers without wrecking differently
        exposed shots."""
        source_entry = require_entry(request.source_id)
        source_edit = edits_store.load_edit(state.folder, request.source_id)

        source_median = median_luminance(source_entry) if request.match_exposure else 0.18

        applied: list[str] = []
        failed: list[dict] = []

        for target_id in request.target_ids:
            if target_id == request.source_id:
                continue
            try:
                target_entry = require_entry(target_id)
                globals_ = source_edit.globals
                if request.match_exposure:
                    globals_ = globals_.model_copy(
                        update={
                            "exposure": recipes.match_exposure(
                                source_median,
                                median_luminance(target_entry),
                                source_edit.globals.exposure,
                            )
                        }
                    )
                # Recipe masks are tonal or edge-relative, so they mean the same
                # thing in every frame and travel with the look. Hand-placed
                # masks stay behind — a radial over a face here would land on a
                # wall there.
                target_edit = source_edit.model_copy(
                    update={
                        "globals": globals_,
                        "masks": [m for m in source_edit.masks if m.origin == "recipe"],
                    }
                )
                edits_store.save_edit(state.folder, target_id, target_edit)
                applied.append(target_id)
            except (HTTPException, DecodeError, OSError) as exc:
                failed.append({"id": target_id, "error": str(exc)})

        return {"applied": applied, "failed": failed}

    # -------------------------------------------------------------------- chat

    @app.post("/api/chat/{image_id}", response_model=ChatResponse)
    async def chat(
        image_id: str,
        request: str = Form(...),
        edit_json: str = Form(...),
        preview: UploadFile = File(...),
    ) -> ChatResponse:
        """Take the currently-rendered preview plus the live edit, and return the
        same edit with the assistant's suggestion applied."""
        require_entry(image_id)

        try:
            current = Edit.model_validate(json.loads(edit_json))
        except (json.JSONDecodeError, ValidationError) as exc:
            raise HTTPException(status_code=400, detail=f"invalid edit: {exc}") from exc

        payload = await preview.read()
        if not payload:
            raise HTTPException(status_code=400, detail="empty preview image")

        sidecar = edits_store.load_sidecar(state.folder, image_id)

        with tempfile.TemporaryDirectory(prefix="photonic-chat-") as workdir:
            preview_path = Path(workdir) / "preview.png"
            preview_path.write_bytes(payload)
            try:
                suggestion = vision.suggest(preview_path, current, request, sidecar.notes)
            except vision.VisionError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

        updated = vision.apply_suggestion(current, suggestion)
        edits_store.save_edit(state.folder, image_id, updated)
        if suggestion.notes is not None:
            edits_store.save_notes(state.folder, image_id, suggestion.notes)

        return ChatResponse(
            changes=suggestion.changes,
            explanation=suggestion.explanation,
            edit=updated,
            notes=suggestion.notes if suggestion.notes is not None else sidecar.notes,
            mask_summary=[
                f"{op.action} {op.mask.name if op.mask else op.mask_id}"
                for op in suggestion.mask_ops
            ],
        )

    @app.get("/api/notes/{image_id}")
    def get_notes(image_id: str) -> dict:
        require_entry(image_id)
        return {"notes": edits_store.load_sidecar(state.folder, image_id).notes}

    @app.put("/api/notes/{image_id}")
    def put_notes(image_id: str, request: NotesRequest) -> dict:
        entry = require_entry(image_id)
        updated = edits_store.save_notes(
            state.folder, image_id, request.notes, entry.primary_path.name
        )
        return {"notes": updated.notes}

    # ------------------------------------------------------------------ export

    @app.post("/api/export/{image_id}")
    async def export(
        image_id: str,
        jpeg: UploadFile = File(...),
        overwrite: bool = Form(False),
        destination: str = Form(""),
    ) -> dict:
        entry = require_entry(image_id)
        payload = await jpeg.read()
        if not payload:
            raise HTTPException(status_code=400, detail="empty export payload")

        try:
            path = export_writer.write_export(
                exports_root,
                image_id,
                payload,
                entry.jpeg_path,
                overwrite=overwrite,
                destination=destination or None,
            )
        except UnsafeDestination as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

        return {"path": str(path), "bytes": len(payload)}

    @app.get("/api/exports")
    def list_exports(destination: str = Query("")) -> dict:
        """Image ids that already have a file under `destination`.

        Recursive, because a run filed by rating puts them in subfolders. Used
        by the continuous exporter to pick up where it left off rather than
        re-rendering a whole shoot after a page reload.
        """
        try:
            directory = export_dir(exports_root, destination or None)
        except UnsafeDestination as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        ids: dict[str, float] = {}
        for path in directory.rglob("*.jpg"):
            if path.is_file():
                # A later duplicate ("DSCF0001-1.jpg") still means the original
                # was exported, so the stem is trimmed back to the image id.
                stem = re.sub(r"-\d+$", "", path.stem)
                ids[stem] = max(ids.get(stem, 0.0), path.stat().st_mtime)
        return {"exported": ids}

    # ---------------------------------------------------------------- frontend

    if frontend_dist is not None and frontend_dist.exists():
        app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="ui")
    else:

        @app.get("/")
        def dev_hint() -> JSONResponse:
            return JSONResponse(
                {
                    "message": "Photonic API is running. Start the UI with `npm run dev`.",
                    "folder": str(state.folder),
                }
            )

    return app
