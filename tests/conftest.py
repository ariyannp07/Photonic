import io
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from photonic.app import create_app
from photonic.image_cache import full_cache, proxy_cache


@pytest.fixture(autouse=True)
def clear_caches():
    """Caches are module-level singletons; leaking them across tests makes
    failures depend on execution order."""
    proxy_cache.clear()
    full_cache.clear()
    yield
    proxy_cache.clear()
    full_cache.clear()


def write_test_jpeg(path: Path, size: tuple[int, int] = (600, 400)) -> Path:
    """A small JPEG with a horizontal gradient and a bright patch.

    Synthetic rather than a real RAF: tests must not depend on the user's photo
    library, and a 40MP X-Trans decode would dominate the suite's runtime.
    """
    width, height = size
    gradient = np.linspace(0.05, 0.9, width, dtype=np.float32)
    rgb = np.zeros((height, width, 3), dtype=np.float32)
    rgb[:, :, 0] = gradient
    rgb[:, :, 1] = gradient * 0.8
    rgb[:, :, 2] = gradient * 0.6
    rgb[: height // 4, : width // 4] = 0.97  # a highlight to clip against

    image = Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=92)
    path.write_bytes(buffer.getvalue())
    return path


@pytest.fixture
def photo_folder(tmp_path: Path) -> Path:
    write_test_jpeg(tmp_path / "SHOT0001.JPG")
    write_test_jpeg(tmp_path / "SHOT0002.JPG", size=(400, 600))
    return tmp_path


@pytest.fixture
def client(photo_folder: Path) -> TestClient:
    # Background warming would race the assertions and decode fixtures nothing
    # is going to read. Tests that care about warming start it explicitly.
    return TestClient(create_app(photo_folder, warm_on_start=False))
