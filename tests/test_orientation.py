"""Portrait frames must stay portrait everywhere they are served.

LibRaw rotates during postprocess, so the editing proxy comes back upright. PIL
does not — it hands back sensor-orientation pixels with the rotation left in an
EXIF tag, and re-saving drops the tag. The thumbnail and camera-JPEG endpoints
both go through PIL, so a portrait photo showed as landscape in the filmstrip
and the comparison view while the canvas beside them was upright.
"""

import io
from pathlib import Path

import piexif
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from photonic.app import create_app

# EXIF orientation 6 and 8 both mean "stored landscape, display portrait".
ROTATED_ORIENTATIONS = (6, 8)


def portrait_jpeg(path: Path, orientation: int) -> Path:
    """A wide image tagged to display rotated — exactly what the camera writes
    for a frame shot vertically."""
    image = Image.new("RGB", (400, 260), (120, 130, 140))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=88)

    exif = {
        "0th": {piexif.ImageIFD.Orientation: orientation},
        "Exif": {},
        "GPS": {},
        "1st": {},
        "thumbnail": None,
    }
    out = io.BytesIO()
    piexif.insert(piexif.dump(exif), buffer.getvalue(), out)
    path.write_bytes(out.getvalue())
    return path


@pytest.fixture
def rotated_folder(tmp_path: Path) -> Path:
    portrait_jpeg(tmp_path / "VERT0001.JPG", orientation=6)
    portrait_jpeg(tmp_path / "VERT0002.JPG", orientation=8)
    # An untagged landscape frame, to prove nothing rotates that shouldn't.
    Image.new("RGB", (400, 260), (90, 90, 90)).save(tmp_path / "FLAT0003.JPG", quality=88)
    return tmp_path


@pytest.fixture
def rotated_client(rotated_folder: Path) -> TestClient:
    return TestClient(create_app(rotated_folder, warm_on_start=False))


def size_of(response) -> tuple[int, int]:
    with Image.open(io.BytesIO(response.content)) as image:
        return image.size


@pytest.mark.parametrize("image_id", ["VERT0001", "VERT0002"])
def test_thumbnail_is_upright(rotated_client: TestClient, image_id: str) -> None:
    width, height = size_of(rotated_client.get(f"/api/thumb/{image_id}"))

    assert height > width, f"{image_id} thumbnail came back landscape"


@pytest.mark.parametrize("image_id", ["VERT0001", "VERT0002"])
def test_camera_jpeg_view_is_upright(rotated_client: TestClient, image_id: str) -> None:
    width, height = size_of(rotated_client.get(f"/api/sooc/{image_id}"))

    assert height > width, f"{image_id} comparison view came back landscape"


@pytest.mark.parametrize("image_id", ["VERT0001", "VERT0002"])
def test_proxy_is_upright(rotated_client: TestClient, image_id: str) -> None:
    response = rotated_client.get(f"/api/proxy/{image_id}")
    width = int(response.headers["X-Width"])
    height = int(response.headers["X-Height"])

    assert height > width, f"{image_id} proxy came back landscape"


@pytest.mark.parametrize("image_id", ["VERT0001", "VERT0002"])
def test_thumbnail_and_proxy_agree(rotated_client: TestClient, image_id: str) -> None:
    """The filmstrip and the canvas must not disagree about which way is up."""
    thumb_w, thumb_h = size_of(rotated_client.get(f"/api/thumb/{image_id}"))
    proxy = rotated_client.get(f"/api/proxy/{image_id}")
    proxy_w = int(proxy.headers["X-Width"])
    proxy_h = int(proxy.headers["X-Height"])

    assert (thumb_h > thumb_w) == (proxy_h > proxy_w)


def test_untagged_landscape_is_left_alone(rotated_client: TestClient) -> None:
    width, height = size_of(rotated_client.get("/api/thumb/FLAT0003"))

    assert width > height


def test_full_resolution_decode_is_upright(rotated_client: TestClient) -> None:
    info = rotated_client.get("/api/fullres/VERT0001/info").json()

    assert info["height"] > info["width"], "export would come out sideways"
