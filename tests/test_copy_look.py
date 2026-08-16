"""Which parts of an edit travel to another photo, and which stay behind."""

from fastapi.testclient import TestClient

from photonic.schemas import Adjustments, Edit, GlobalParams, LumaRange, Mask
from photonic.schemas import FullGeom, LinearGeom, RadialGeom


def recipe_mask() -> Mask:
    """Tonal: "the highlights". Means the same thing in any photograph."""
    return Mask(
        id="r-lamps",
        name="Lamps",
        geometry=FullGeom(),
        luma_range=LumaRange(low=0.6, high=1.0, softness=0.25),
        adjustments=Adjustments(temperature=20.0),
        origin="recipe",
    )


def gradient_mask() -> Mask:
    return Mask(
        id="r-sky",
        name="Sky",
        geometry=LinearGeom(x=0.5, y=0.3, angle=0.0, width=0.5),
        adjustments=Adjustments(exposure=-0.3),
        origin="recipe",
    )


def hand_placed_mask() -> Mask:
    """Positional: sits over a face in this frame and nowhere else."""
    return Mask(
        id="m-face",
        name="Face",
        geometry=RadialGeom(cx=0.31, cy=0.42, rx=0.15, ry=0.19),
        adjustments=Adjustments(exposure=0.5),
        origin="manual",
    )


def put(client: TestClient, image_id: str, edit: Edit) -> None:
    response = client.put(f"/api/edit/{image_id}", json=edit.model_dump(mode="json"))
    assert response.status_code == 200


def test_recipe_masks_travel_with_the_look(client: TestClient) -> None:
    put(
        client,
        "SHOT0001",
        Edit(globals=GlobalParams(vibrance=25.0), masks=[recipe_mask(), gradient_mask()]),
    )

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    masks = client.get("/api/edit/SHOT0002").json()["masks"]
    assert {mask["name"] for mask in masks} == {"Lamps", "Sky"}


def test_hand_placed_masks_stay_behind(client: TestClient) -> None:
    """A radial over a subject would land on empty wall in the next frame."""
    put(client, "SHOT0001", Edit(masks=[recipe_mask(), hand_placed_mask()]))

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    masks = client.get("/api/edit/SHOT0002").json()["masks"]
    assert [mask["name"] for mask in masks] == ["Lamps"]


def test_the_source_photo_keeps_its_own_masks(client: TestClient) -> None:
    put(client, "SHOT0001", Edit(masks=[recipe_mask(), hand_placed_mask()]))

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    assert len(client.get("/api/edit/SHOT0001").json()["masks"]) == 2


def test_globals_travel_intact(client: TestClient) -> None:
    put(
        client,
        "SHOT0001",
        Edit(globals=GlobalParams(saturation=-20.0, contrast=24.0, blacks=-16.0)),
    )

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    globals_ = client.get("/api/edit/SHOT0002").json()["globals"]
    assert globals_["saturation"] == -20.0
    assert globals_["contrast"] == 24.0
    assert globals_["blacks"] == -16.0


def test_exposure_is_rebalanced_per_photo(client: TestClient) -> None:
    """The two fixtures have different brightness, so matching should not copy
    the source exposure verbatim."""
    put(client, "SHOT0001", Edit(globals=GlobalParams(exposure=0.4)))

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": True},
    )

    result = client.get("/api/edit/SHOT0002").json()["globals"]["exposure"]
    assert -5.0 <= result <= 5.0
