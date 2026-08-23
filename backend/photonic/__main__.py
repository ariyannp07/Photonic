"""Entry point: `python -m photonic --folder <path>`."""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

import uvicorn

from .app import create_app
from .catalog import CatalogError

DEFAULT_PORT = 8765


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="photonic", description="Local RAW photo editor")
    parser.add_argument("--folder", required=True, type=Path, help="folder of photos to edit")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument(
        "--export-root",
        type=Path,
        default=None,
        help=(
            "where finished JPEGs are written (default: the photo folder). "
            "Use it to keep exports beside a folder of originals rather than "
            "inside it, e.g. --folder Trip/Originals --export-root Trip"
        ),
    )
    parser.add_argument(
        "--auto-export",
        action="store_true",
        help="start with continuous export on: every photo you mark with the "
        "check is written in the background, filed by rating",
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--dist",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "frontend" / "dist",
        help="built frontend to serve; omit during development",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s  %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    try:
        app = create_app(
            args.folder,
            frontend_dist=args.dist,
            export_root=args.export_root,
            auto_export=args.auto_export,
        )
    except CatalogError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
