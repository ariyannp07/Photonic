"""Bulk export lands in one named folder, and cannot land anywhere else."""

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from photonic.catalog import UnsafeDestination, export_dir


def jpeg_bytes() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (40, 30), (180, 170, 160)).save(buffer, format="JPEG")
    return buffer.getvalue()


def test_default_destination(tmp_path: Path) -> None:
    assert export_dir(tmp_path).name == "Exported"


def test_named_destination_is_created(tmp_path: Path) -> None:
    path = export_dir(tmp_path, "Istanbul Selects")

    assert path.name == "Istanbul Selects"
    assert path.is_dir()


@pytest.mark.parametrize(
    "name",
    ["../escape", "../../etc", "/absolute", "nested/path", "..", ".", "with\0null", "~/elsewhere"],
)
def test_destinations_that_would_escape_are_refused(tmp_path: Path, name: str) -> None:
    with pytest.raises(UnsafeDestination):
        export_dir(tmp_path, name)


@pytest.mark.parametrize("name", ["", "   ", None])
def test_blank_names_mean_the_default_folder(tmp_path: Path, name: str | None) -> None:
    assert export_dir(tmp_path, name).name == "Exported"


def test_export_writes_to_the_named_folder(client: TestClient, photo_folder: Path) -> None:
    response = client.post(
        "/api/export/SHOT0001",
        files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
        data={"destination": "Selects"},
    )

    assert response.status_code == 200
    assert Path(response.json()["path"]).parent == photo_folder / "Selects"


def test_a_batch_lands_together(client: TestClient, photo_folder: Path) -> None:
    for image_id in ("SHOT0001", "SHOT0002"):
        client.post(
            f"/api/export/{image_id}",
            files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
            data={"destination": "Final"},
        )

    written = sorted(p.name for p in (photo_folder / "Final").glob("*.jpg"))
    assert written == ["SHOT0001.jpg", "SHOT0002.jpg"]


def test_unsafe_destination_is_a_client_error(client: TestClient) -> None:
    response = client.post(
        "/api/export/SHOT0001",
        files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
        data={"destination": "../outside"},
    )

    assert response.status_code == 400


def test_blank_destination_falls_back_to_the_default(client: TestClient, photo_folder: Path) -> None:
    response = client.post(
        "/api/export/SHOT0001",
        files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
        data={"destination": ""},
    )

    assert Path(response.json()["path"]).parent == photo_folder / "Exported"
