"""Which model the chat box asks for, and how that is chosen."""

from __future__ import annotations

import importlib

from photonic import vision


def _reload(monkeypatch, value: str | None):
    if value is None:
        monkeypatch.delenv("PHOTONIC_VISION_MODEL", raising=False)
    else:
        monkeypatch.setenv("PHOTONIC_VISION_MODEL", value)
    return importlib.reload(vision)


def test_defaults_to_opus(monkeypatch) -> None:
    assert _reload(monkeypatch, None).DEFAULT_MODEL == "opus"


def test_an_env_var_can_choose_a_cheaper_model(monkeypatch) -> None:
    # Someone billing per token against the API may prefer a cheaper model to
    # no chat at all.
    assert _reload(monkeypatch, "sonnet").DEFAULT_MODEL == "sonnet"


def test_blank_or_whitespace_falls_back_rather_than_asking_for_nothing(monkeypatch) -> None:
    # An empty variable is a common shell accident; passing "" to --model would
    # fail the call with a message nobody could act on.
    assert _reload(monkeypatch, "").DEFAULT_MODEL == "opus"
    assert _reload(monkeypatch, "   ").DEFAULT_MODEL == "opus"


def test_the_module_is_left_on_the_default(monkeypatch) -> None:
    _reload(monkeypatch, None)
    assert vision.DEFAULT_MODEL == "opus"
