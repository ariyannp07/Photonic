"""Ratings and flags: how a shoot gets narrowed down before a bulk export."""

from pathlib import Path
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from photonic.edits_store import (
    XMP_NS,
    load_sidecar,
    save_edit,
    save_rating,
    sidecar_path,
)
from photonic.schemas import Edit, GlobalParams


def test_default_is_unrated(tmp_path: Path) -> None:
    sidecar = load_sidecar(tmp_path, "DSCF0452")

    assert sidecar.rating == 0
    assert sidecar.flag == "none"


def test_rating_round_trips(tmp_path: Path) -> None:
    save_rating(tmp_path, "DSCF0452", rating=4)

    assert load_sidecar(tmp_path, "DSCF0452").rating == 4


def test_flag_round_trips(tmp_path: Path) -> None:
    save_rating(tmp_path, "DSCF0452", flag="pick")

    assert load_sidecar(tmp_path, "DSCF0452").flag == "pick"


def test_rating_uses_the_standard_xmp_field(tmp_path: Path) -> None:
    """Written as xmp:Rating rather than buried in Photonic's own blob, so other
    XMP-aware tools read it as a rating."""
    save_rating(tmp_path, "DSCF0452", rating=3)

    text = sidecar_path(tmp_path, "DSCF0452").read_text(encoding="utf-8")
    body = text[text.index("<x:xmpmeta") : text.index("</x:xmpmeta>") + len("</x:xmpmeta>")]
    description = ElementTree.fromstring(body).find(
        ".//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}Description"
    )

    assert description is not None
    assert description.get(f"{{{XMP_NS}}}Rating") == "3"


def test_rating_is_clamped(tmp_path: Path) -> None:
    save_rating(tmp_path, "DSCF0452", rating=99)
    assert load_sidecar(tmp_path, "DSCF0452").rating == 5

    save_rating(tmp_path, "DSCF0452", rating=-4)
    assert load_sidecar(tmp_path, "DSCF0452").rating == 0


def test_rating_survives_an_edit(tmp_path: Path) -> None:
    save_rating(tmp_path, "DSCF0452", rating=5, flag="pick")
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=0.5)))

    sidecar = load_sidecar(tmp_path, "DSCF0452")
    assert sidecar.rating == 5
    assert sidecar.flag == "pick"
    assert sidecar.edit.globals.exposure == 0.5


def test_edit_survives_a_rating(tmp_path: Path) -> None:
    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(vibrance=30.0)))
    save_rating(tmp_path, "DSCF0452", rating=2)

    sidecar = load_sidecar(tmp_path, "DSCF0452")
    assert sidecar.edit.globals.vibrance == 30.0
    assert sidecar.rating == 2


def test_updating_one_field_leaves_the_other(tmp_path: Path) -> None:
    save_rating(tmp_path, "DSCF0452", rating=4, flag="pick")
    save_rating(tmp_path, "DSCF0452", rating=2)

    sidecar = load_sidecar(tmp_path, "DSCF0452")
    assert sidecar.rating == 2
    assert sidecar.flag == "pick", "flag should not be cleared by a rating change"


# --------------------------------------------------------------------- API


def test_rating_via_the_api(client: TestClient) -> None:
    response = client.put("/api/rating/SHOT0001", json={"rating": 4, "flag": "pick"})

    assert response.json() == {"rating": 4, "flag": "pick"}
    assert client.get("/api/rating/SHOT0001").json()["rating"] == 4


def test_ratings_appear_in_the_filmstrip_listing(client: TestClient) -> None:
    client.put("/api/rating/SHOT0001", json={"rating": 5})

    images = {item["id"]: item for item in client.get("/api/images").json()}
    assert images["SHOT0001"]["rating"] == 5
    assert images["SHOT0002"]["rating"] == 0


def test_rating_a_photo_does_not_mark_it_edited(client: TestClient) -> None:
    """Rating writes a sidecar, but the Edited filter should mean "has
    adjustments", not "has a file"."""
    client.put("/api/rating/SHOT0001", json={"rating": 4, "flag": "pick"})

    images = {item["id"]: item for item in client.get("/api/images").json()}
    assert images["SHOT0001"]["edited"] is False
    assert images["SHOT0001"]["rating"] == 4


def test_an_actual_edit_does_mark_it_edited(client: TestClient) -> None:
    client.put("/api/rating/SHOT0001", json={"rating": 4})
    client.put(
        "/api/edit/SHOT0001",
        json=Edit(globals=GlobalParams(exposure=0.4)).model_dump(mode="json"),
    )

    images = {item["id"]: item for item in client.get("/api/images").json()}
    assert images["SHOT0001"]["edited"] is True


def test_out_of_range_rating_is_rejected(client: TestClient) -> None:
    assert client.put("/api/rating/SHOT0001", json={"rating": 9}).status_code == 422


def test_unknown_flag_is_rejected(client: TestClient) -> None:
    assert client.put("/api/rating/SHOT0001", json={"flag": "maybe"}).status_code == 422


def test_copying_a_look_does_not_copy_the_rating(client: TestClient) -> None:
    """Ratings are decisions about individual photographs. Stamping the source's
    rating across a selection would silently destroy a cull."""
    client.put("/api/rating/SHOT0001", json={"rating": 5, "flag": "pick"})
    client.put("/api/rating/SHOT0002", json={"rating": 1})
    client.put("/api/edit/SHOT0001", json=Edit(globals=GlobalParams(vibrance=20.0)).model_dump(mode="json"))

    client.post(
        "/api/copy-look",
        json={"source_id": "SHOT0001", "target_ids": ["SHOT0002"], "match_exposure": False},
    )

    assert client.get("/api/rating/SHOT0002").json() == {"rating": 1, "flag": "none"}
    assert client.get("/api/edit/SHOT0002").json()["globals"]["vibrance"] == 20.0


def test_resetting_an_edit_keeps_the_rating(client: TestClient) -> None:
    client.put("/api/rating/SHOT0001", json={"rating": 4})
    client.put("/api/edit/SHOT0001", json=Edit(globals=GlobalParams(exposure=1.0)).model_dump(mode="json"))

    client.delete("/api/edit/SHOT0001")

    assert client.get("/api/rating/SHOT0001").json()["rating"] == 4
    assert client.get("/api/edit/SHOT0001").json()["globals"]["exposure"] == 0.0


def test_resetting_an_unrated_edit_removes_the_sidecar(tmp_path: Path) -> None:
    from photonic.edits_store import delete_edit

    save_edit(tmp_path, "DSCF0452", Edit(globals=GlobalParams(exposure=1.0)))

    assert delete_edit(tmp_path, "DSCF0452") is True
    assert not sidecar_path(tmp_path, "DSCF0452").exists()


@pytest.mark.parametrize("flag", ["none", "pick", "reject"])
def test_all_flags_persist(tmp_path: Path, flag: str) -> None:
    save_rating(tmp_path, "DSCF0452", flag=flag)  # type: ignore[arg-type]

    assert load_sidecar(tmp_path, "DSCF0452").flag == flag
