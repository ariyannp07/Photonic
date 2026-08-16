"""Crop geometry must tolerate floating-point noise.

Reported live: cropping a photo then using chat failed with
"crop.x Input should be greater than or equal to 0 ... input_value=-9.79e-07".
The browser's fit-to-frame bisection lands a ten-millionth below zero, and
rejecting that failed the *entire* edit save — adjustments and all — not just
the crop.
"""

import pytest
from fastapi.testclient import TestClient

from photonic.schemas import Crop, Edit, GlobalParams


def test_the_exact_reported_value_is_accepted() -> None:
    assert Crop(x=-9.792847133760496e-07).x == 0.0


@pytest.mark.parametrize("value", [-1e-6, -1e-9, -0.0, 0.0])
def test_negative_noise_clamps_to_zero(value: float) -> None:
    assert Crop(x=value, y=value).x == 0.0


@pytest.mark.parametrize("value", [1.0000001, 1.5, 2.0])
def test_oversize_clamps_to_the_frame(value: float) -> None:
    crop = Crop(w=value, h=value)
    assert crop.w == 1.0 and crop.h == 1.0


def test_a_real_crop_is_untouched() -> None:
    crop = Crop(x=0.25, y=0.25, w=0.5, h=0.5, angle=3.0)

    assert (crop.x, crop.y, crop.w, crop.h, crop.angle) == (0.25, 0.25, 0.5, 0.5, 3.0)


def test_a_degenerate_size_never_becomes_zero() -> None:
    assert Crop(w=0.0).w > 0.0


def test_an_edit_with_noisy_crop_still_saves(client: TestClient) -> None:
    """The failure that mattered: the whole edit was lost, not just the crop."""
    edit = Edit(globals=GlobalParams(exposure=0.8, vibrance=25.0))
    payload = edit.model_dump(mode="json")
    payload["crop"] = {"x": -9.792847133760496e-07, "y": 0.0, "w": 1.0, "h": 1.0, "angle": 0.0}

    assert client.put("/api/edit/SHOT0001", json=payload).status_code == 200
    assert client.get("/api/edit/SHOT0001").json()["globals"]["exposure"] == 0.8


def test_chat_accepts_a_noisy_crop(client: TestClient, monkeypatch) -> None:
    import json as _json

    from photonic import vision

    monkeypatch.setattr(
        vision, "suggest",
        lambda *a, **k: vision.VisionSuggestion(changes={"exposure": 0.3}, explanation="ok"),
    )

    payload = Edit().model_dump(mode="json")
    payload["crop"] = {"x": -9.79e-07, "y": -1e-8, "w": 0.5, "h": 0.5, "angle": 0.0}

    response = client.post(
        "/api/chat/SHOT0001",
        data={"request": "warmer", "edit_json": _json.dumps(payload)},
        files={"preview": ("p.png", b"\x89PNG\r\n", "image/png")},
    )

    assert response.status_code == 200, response.json()
