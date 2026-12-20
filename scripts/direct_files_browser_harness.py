#!/usr/bin/env python3
"""Serve both live library browsers with isolated managed configuration and SQLite."""

from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path
from wsgiref.simple_server import make_server

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from mediaflow.interfaces.v2_ui import asset_root  # noqa: E402
from scripts import operations_inventory_harness as inventory  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4185)
    args = parser.parse_args(argv)
    if not (asset_root() / "index.html").is_file():
        print(
            "harness: built V2 artifact is missing; run `npm --prefix web run build` first",
            file=sys.stderr,
        )
        return 2

    temporary_root = Path(tempfile.mkdtemp(prefix="mediaflow-direct-files-browser-"))
    database = temporary_root / "direct-files.sqlite3"
    managed_root = temporary_root / "managed"
    (managed_root / "source").mkdir(parents=True)
    (managed_root / "destination").mkdir(parents=True)
    repository, managed, api = inventory.build_managed_fixture(
        database,
        managed_root,
        include_cross_storage_destinations=True,
    )
    for kind in ("Resource", "Media"):
        library_root = (
            managed_root / "source"
            if kind == "Resource"
            else managed_root / "destination" / "Movies"
        )
        # Dedicated grid-view fixtures. The long listing drives the bounded
        # grid rail and its last-card reachability, while the short listing
        # proves an ordinary directory draws no unnecessary rail. Neither
        # directory is consumed by the batch Delete journeys above.
        grid = library_root / f"Browser-Grid-{kind}-Directory"
        grid.mkdir()
        for index in range(50):
            (grid / f"grid-{index:03d}.txt").write_text(
                f"{kind.lower()} grid fixture {index}", encoding="utf-8"
            )
        grid_short = library_root / f"Browser-Grid-{kind}-Short-Directory"
        grid_short.mkdir()
        (grid_short / "grid-short.txt").write_text(
            f"{kind.lower()} grid short fixture", encoding="utf-8"
        )
        scroll = library_root / f"Browser-Scroll-{kind}"
        scroll.mkdir()
        for index in range(112):
            (scroll / f"scroll-{index:03d}.mkv").touch()
    (managed_root / "source" / "Browser-Rename-Resource.txt").write_text(
        "resource rename fixture", encoding="utf-8"
    )
    resource_directory = managed_root / "source" / "Browser-Rename-Resource-Directory"
    resource_directory.mkdir()
    (resource_directory / "child.txt").write_text("child", encoding="utf-8")
    media_root = managed_root / "destination" / "Movies"
    (media_root / "Browser-Rename-Media.txt").write_text("media rename fixture", encoding="utf-8")
    media_directory = media_root / "Browser-Rename-Media-Directory"
    media_directory.mkdir()
    (media_directory / "child.txt").write_text("child", encoding="utf-8")
    inventory.STATE = inventory.AppState(
        database,
        repository=repository,
        api=api,
        managed=managed,
    )
    with make_server(
        args.host,
        args.port,
        inventory.application,
        server_class=inventory.ThreadingWSGIServer,
        handler_class=inventory.QuietHandler,
    ) as server:
        print(f"direct Files browser harness: http://{args.host}:{args.port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            repository.close()
            managed.configuration_repository.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
