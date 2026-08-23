"""Exports can live beside the photo folder, without loosening the web guard.

The destination that arrives over HTTP is still confined; what changed is that
the operator chooses what it is confined *to* when launching the server. That
is what lets `Trip/Originals` be edited while finished JPEGs land in
`Trip/Exported`, matching how a shoot is usually filed.
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from photonic.app import create_app


def jpeg_bytes() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (32, 24), (140, 130, 120)).save(buffer, format="JPEG")
    return buffer.getvalue()


@pytest.fixture()
def trip(tmp_path: Path) -> Path:
    """A shoot filed the usual way: originals in a subfolder."""
    originals = tmp_path / "Originals"
    originals.mkdir()
    for name in ("SHOT0001", "SHOT0002"):
        Image.new("RGB", (48, 32), (90, 100, 110)).save(originals / f"{name}.JPG")
    return tmp_path


def client_for(trip: Path, export_root: Path | None) -> TestClient:
    return TestClient(
        create_app(trip / "Originals", warm_on_start=False, export_root=export_root)
    )


def test_exports_default_to_the_photo_folder(trip: Path) -> None:
    with client_for(trip, None) as client:
        response = client.post(
            "/api/export/SHOT0001",
            files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
            data={"destination": "Exported"},
        )
    assert response.status_code == 200
    assert Path(response.json()["path"]).parent == trip / "Originals" / "Exported"


def test_an_export_root_puts_them_beside_the_originals(trip: Path) -> None:
    with client_for(trip, trip) as client:
        response = client.post(
            "/api/export/SHOT0001",
            files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
            data={"destination": "Exported/5 stars"},
        )
    assert response.status_code == 200
    assert Path(response.json()["path"]) == trip / "Exported" / "5 stars" / "SHOT0001.jpg"


@pytest.mark.parametrize("destination", ["../escape", "/absolute", "a/b/c", "..", "Exported/.."])
def test_the_browser_still_cannot_choose_where_that_root_is(trip: Path, destination: str) -> None:
    # The root moved; the guard did not. A crafted destination is refused just
    # as before, it simply resolves against the root the operator picked.
    with client_for(trip, trip) as client:
        response = client.post(
            "/api/export/SHOT0001",
            files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
            data={"destination": destination},
        )
    assert response.status_code == 400


def test_the_export_root_is_created_if_it_does_not_exist(tmp_path: Path, trip: Path) -> None:
    root = tmp_path / "somewhere" / "new"
    with client_for(trip, root) as client:
        client.post(
            "/api/export/SHOT0001",
            files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
            data={"destination": "Exported"},
        )
    assert (root / "Exported").is_dir()


class TestExportsListing:
    def test_empty_before_anything_is_written(self, trip: Path) -> None:
        with client_for(trip, trip) as client:
            assert client.get("/api/exports", params={"destination": "Exported"}).json() == {
                "exported": {}
            }

    def test_reports_what_has_been_written(self, trip: Path) -> None:
        with client_for(trip, trip) as client:
            client.post(
                "/api/export/SHOT0001",
                files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
                data={"destination": "Exported"},
            )
            body = client.get("/api/exports", params={"destination": "Exported"}).json()
        assert set(body["exported"]) == {"SHOT0001"}
        assert body["exported"]["SHOT0001"] > 0

    def test_finds_them_inside_rating_subfolders(self, trip: Path) -> None:
        # A run filed by rating nests them, and the exporter still has to know
        # they are done or it would render the whole shoot again.
        with client_for(trip, trip) as client:
            client.post(
                "/api/export/SHOT0001",
                files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
                data={"destination": "Exported/5 stars"},
            )
            body = client.get("/api/exports", params={"destination": "Exported"}).json()
        assert set(body["exported"]) == {"SHOT0001"}

    def test_a_numbered_duplicate_still_counts_as_exported(self, trip: Path) -> None:
        with client_for(trip, trip) as client:
            for _ in range(2):
                client.post(
                    "/api/export/SHOT0001",
                    files={"jpeg": ("out.jpg", jpeg_bytes(), "image/jpeg")},
                    data={"destination": "Exported"},
                )
            body = client.get("/api/exports", params={"destination": "Exported"}).json()
        # SHOT0001.jpg and SHOT0001-1.jpg are one photograph, not two.
        assert set(body["exported"]) == {"SHOT0001"}

    def test_a_crafted_destination_is_refused(self, trip: Path) -> None:
        with client_for(trip, trip) as client:
            assert client.get("/api/exports", params={"destination": "../.."}).status_code == 400
