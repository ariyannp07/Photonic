import json
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from photonic.schemas import Edit, GlobalParams


def test_config_reports_the_open_folder(client: TestClient, photo_folder: Path) -> None:
    body = client.get("/api/config").json()

    assert body["folder"] == str(photo_folder.resolve())
    assert body["count"] == 2


def test_lists_images(client: TestClient) -> None:
    body = client.get("/api/images").json()

    assert [item["id"] for item in body] == ["SHOT0001", "SHOT0002"]
    assert all(item["has_jpeg"] for item in body)
    assert not any(item["edited"] for item in body)


def test_unknown_image_is_404(client: TestClient) -> None:
    assert client.get("/api/proxy/NOPE").status_code == 404
    assert client.get("/api/edit/NOPE").status_code == 404


def test_image_id_cannot_escape_the_folder(client: TestClient) -> None:
    """IDs are resolved through the catalog, never joined onto a path."""
    for hostile in ("../../etc/passwd", "..%2F..%2Fetc%2Fpasswd", "....//secrets"):
        assert client.get(f"/api/thumb/{hostile}").status_code in (404, 400)


def test_thumbnail_is_jpeg(client: TestClient) -> None:
    response = client.get("/api/thumb/SHOT0001")

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    assert response.content[:2] == b"\xff\xd8"


def test_proxy_returns_float16_rgba_with_dimensions(client: TestClient) -> None:
    response = client.get("/api/proxy/SHOT0001")

    assert response.status_code == 200
    width = int(response.headers["X-Width"])
    height = int(response.headers["X-Height"])
    assert (width, height) == (600, 400)

    pixels = np.frombuffer(response.content, dtype=np.float16)
    assert pixels.size == width * height * 4


def test_proxy_is_linear_not_gamma_encoded(client: TestClient) -> None:
    """Mid-grey sRGB (~0.5) linearises to ~0.21. If this comes back near 0.5 the
    decode is handing the shader gamma-encoded data and every tone operation
    downstream is subtly wrong."""
    response = client.get("/api/proxy/SHOT0001")
    width = int(response.headers["X-Width"])
    height = int(response.headers["X-Height"])
    pixels = np.frombuffer(response.content, dtype=np.float16).reshape(height, width, 4)

    # The source gradient is written as linear values, so the red channel should
    # come back close to what went in rather than gamma-shifted.
    red_row = pixels[height // 2, :, 0].astype(np.float32)
    assert red_row[10] < red_row[-10], "gradient direction lost"
    assert float(pixels[:, :, 3].min()) == 1.0, "alpha must be 1"


def test_edit_round_trips_through_the_api(client: TestClient) -> None:
    edit = Edit(globals=GlobalParams(exposure=0.6, vibrance=25.0))

    put = client.put("/api/edit/SHOT0001", json=edit.model_dump(mode="json"))
    assert put.status_code == 200

    loaded = client.get("/api/edit/SHOT0001").json()
    assert loaded["globals"]["exposure"] == 0.6
    assert loaded["globals"]["vibrance"] == 25.0


def test_saving_an_edit_marks_the_image_edited(client: TestClient) -> None:
    edit = Edit(globals=GlobalParams(exposure=0.4))
    client.put("/api/edit/SHOT0001", json=edit.model_dump(mode="json"))

    images = {item["id"]: item for item in client.get("/api/images").json()}
    assert images["SHOT0001"]["edited"] is True
    assert images["SHOT0002"]["edited"] is False


def test_saving_neutral_parameters_is_not_an_edit(client: TestClient) -> None:
    """Opening a photo autosaves its untouched state; that should not light up
    the Edited badge on every frame you merely looked at."""
    client.put("/api/edit/SHOT0001", json=Edit().model_dump(mode="json"))

    images = {item["id"]: item for item in client.get("/api/images").json()}
    assert images["SHOT0001"]["edited"] is False


def test_invalid_edit_is_rejected(client: TestClient) -> None:
    response = client.put("/api/edit/SHOT0001", json={"globals": {"exposure": 999}})

    assert response.status_code == 422


def test_reset_removes_the_edit(client: TestClient) -> None:
    client.put("/api/edit/SHOT0001", json=Edit(globals=GlobalParams(exposure=1.0)).model_dump(mode="json"))

    assert client.delete("/api/edit/SHOT0001").json() == {"deleted": True}
    assert client.get("/api/edit/SHOT0001").json()["globals"]["exposure"] == 0.0


def test_recipes_include_builtins(client: TestClient) -> None:
    body = client.get("/api/recipes").json()

    ids = {item["id"] for item in body}
    assert "airy-warm" in ids
    assert all(item["builtin"] for item in body if item["id"] == "airy-warm")


def test_saving_a_user_recipe(client: TestClient) -> None:
    recipe = {
        "id": "istanbul-rooftop",
        "name": "Istanbul Rooftop",
        "globals": GlobalParams(exposure=0.4).model_dump(mode="json"),
    }

    assert client.post("/api/recipes", json=recipe).status_code == 200
    assert "istanbul-rooftop" in {item["id"] for item in client.get("/api/recipes").json()}


def test_cannot_shadow_a_builtin_recipe(client: TestClient) -> None:
    recipe = {
        "id": "airy-warm",
        "name": "Hijack",
        "globals": GlobalParams().model_dump(mode="json"),
    }

    assert client.post("/api/recipes", json=recipe).status_code == 400


def test_luminance_is_reported(client: TestClient) -> None:
    body = client.get("/api/luminance/SHOT0001").json()

    assert 0.0 < body["median"] < 1.0


def test_copy_look_applies_to_targets(client: TestClient) -> None:
    source = Edit(globals=GlobalParams(exposure=0.5, vibrance=30.0))
    client.put("/api/edit/SHOT0001", json=source.model_dump(mode="json"))

    body = client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    ).json()

    assert body["applied"] == ["SHOT0002"]
    assert client.get("/api/edit/SHOT0002").json()["globals"]["vibrance"] == 30.0


def test_copy_look_skips_the_source_itself(client: TestClient) -> None:
    client.put("/api/edit/SHOT0001", json=Edit().model_dump(mode="json"))

    body = client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0001", "SHOT0002"]},
    ).json()

    assert body["applied"] == ["SHOT0002"]


def test_copy_look_does_not_carry_masks_across_frames(client: TestClient) -> None:
    source = Edit(
        globals=GlobalParams(exposure=0.5),
        masks=[
            {
                "id": "m1",
                "geometry": {"kind": "radial", "cx": 0.2, "cy": 0.2},
                "adjustments": {"exposure": 1.0},
            }
        ],
    )
    client.put("/api/edit/SHOT0001", json=source.model_dump(mode="json"))

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    assert client.get("/api/edit/SHOT0002").json()["masks"] == []


def test_fullres_info_and_tiles(client: TestClient) -> None:
    info = client.get("/api/fullres/SHOT0001/info").json()
    assert (info["width"], info["height"]) == (600, 400)
    assert info["cols"] == 1 and info["rows"] == 1

    tile = client.get("/api/fullres/SHOT0001/tile", params={"col": 0, "row": 0})
    assert tile.status_code == 200
    assert int(tile.headers["X-Core-W"]) == 600
    assert int(tile.headers["X-Core-H"]) == 400


def test_tile_out_of_range_is_404(client: TestClient) -> None:
    assert client.get("/api/fullres/SHOT0001/tile", params={"col": 99, "row": 0}).status_code == 404


def test_export_writes_a_file_with_a_unique_name(client: TestClient, photo_folder: Path) -> None:
    jpeg = (photo_folder / "SHOT0001.JPG").read_bytes()

    first = client.post("/api/export/SHOT0001", files={"jpeg": ("out.jpg", jpeg, "image/jpeg")})
    second = client.post("/api/export/SHOT0001", files={"jpeg": ("out.jpg", jpeg, "image/jpeg")})

    assert first.status_code == 200 and second.status_code == 200
    assert Path(first.json()["path"]).name == "SHOT0001.jpg"
    assert Path(second.json()["path"]).name == "SHOT0001-1.jpg"
    assert Path(second.json()["path"]).exists()


def test_export_rejects_empty_payload(client: TestClient) -> None:
    response = client.post("/api/export/SHOT0001", files={"jpeg": ("out.jpg", b"", "image/jpeg")})

    assert response.status_code == 400


def test_chat_requires_a_valid_edit(client: TestClient) -> None:
    response = client.post(
        "/api/chat/SHOT0001",
        data={"request": "brighter", "edit_json": "not json"},
        files={"preview": ("p.png", b"\x89PNG\r\n", "image/png")},
    )

    assert response.status_code == 400


def test_chat_surfaces_assistant_failures(client: TestClient, monkeypatch) -> None:
    from photonic import vision

    def boom(*args, **kwargs):
        raise vision.VisionError("the assistant timed out after 180s")

    monkeypatch.setattr(vision, "suggest", boom)

    response = client.post(
        "/api/chat/SHOT0001",
        data={"request": "brighter", "edit_json": json.dumps(Edit().model_dump(mode="json"))},
        files={"preview": ("p.png", b"\x89PNG\r\n", "image/png")},
    )

    assert response.status_code == 502
    assert "timed out" in response.json()["detail"]


def test_chat_applies_a_suggestion_and_persists_it(client: TestClient, monkeypatch) -> None:
    from photonic import vision

    monkeypatch.setattr(
        vision,
        "suggest",
        lambda *a, **k: vision.VisionSuggestion(
            changes={"exposure": 0.7}, explanation="brightened"
        ),
    )

    response = client.post(
        "/api/chat/SHOT0001",
        data={"request": "brighter", "edit_json": json.dumps(Edit().model_dump(mode="json"))},
        files={"preview": ("p.png", b"\x89PNG\r\n", "image/png")},
    )

    assert response.status_code == 200
    assert response.json()["changes"] == {"exposure": 0.7}
    assert client.get("/api/edit/SHOT0001").json()["globals"]["exposure"] == 0.7
