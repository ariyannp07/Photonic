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
    [
        "../escape",
        "../../etc",
        "/absolute",
        "..",
        ".",
        "with\0null",
        "~/elsewhere",
        # Nesting is allowed one level deep, but not as a way out.
        "Exported/../../etc",
        "Exported/..",
        "../Exported/5 stars",
        # Three levels is past what filing by rating needs.
        "a/b/c",
        "Exported/5 stars/extra",
        r"back\slash",
    ],
)
def test_destinations_that_would_escape_are_refused(tmp_path: Path, name: str) -> None:
    with pytest.raises(UnsafeDestination):
        export_dir(tmp_path, name)


def test_one_level_of_nesting_is_allowed_for_filing_by_rating(tmp_path: Path) -> None:
    path = export_dir(tmp_path, "Exported/5 stars")

    assert path.is_dir()
    assert path.name == "5 stars"
    assert path.parent == tmp_path / "Exported"


def test_nested_destinations_stay_inside_the_photo_folder(tmp_path: Path) -> None:
    path = export_dir(tmp_path, "Exported/Unrated")

    assert tmp_path.resolve() in path.resolve().parents


def test_a_symlinked_subfolder_cannot_be_used_to_escape(tmp_path: Path) -> None:
    outside = tmp_path.parent / "outside_the_folder"
    outside.mkdir(exist_ok=True)
    (tmp_path / "Exported").mkdir()
    (tmp_path / "Exported" / "away").symlink_to(outside, target_is_directory=True)

    with pytest.raises(UnsafeDestination):
        export_dir(tmp_path, "Exported/away")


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


@pytest.mark.parametrize("name", ["/absolute", "/", "//", "a//b", "/Exported/5 stars"])
def test_an_absolute_path_is_refused_not_reinterpreted(tmp_path: Path, name: str) -> None:
    # Discarding empty segments would turn "/absolute" into the relative folder
    # "absolute" — quietly accepting a path that was asking to be refused.
    with pytest.raises(UnsafeDestination):
        export_dir(tmp_path, name)


def test_a_trailing_slash_is_a_typo_not_an_error(tmp_path: Path) -> None:
    assert export_dir(tmp_path, "Exported/").name == "Exported"
    assert export_dir(tmp_path, "Exported/5 stars/").name == "5 stars"
