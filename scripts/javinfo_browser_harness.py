#!/usr/bin/env python3
"""Real Files/Worker journey with synthetic exact-number catalog HTTP transports."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from wsgiref.simple_server import make_server

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mediaflow.application.metadata import MetadataProviderRegistry  # noqa: E402
from mediaflow.infrastructure.javinfo import (  # noqa: E402
    JAVINFO_CATALOGS,
    JavinfoConfig,
    JavinfoProvider,
    JavinfoSession,
)
from mediaflow.infrastructure.libredmm import LibreDmmSession  # noqa: E402
from mediaflow.infrastructure.metadata_provider_bootstrap import (  # noqa: E402
    metadata_provider_registry_from_environment,
)
from mediaflow.infrastructure.tmdb import HttpxTransport  # noqa: E402
from scripts import operations_inventory_harness as inventory  # noqa: E402

SOURCE_FILES = ("DEMO-101.1080p.mkv", "FC2-PPV-1234566.1080p.mkv")
CATALOG_HITS = {
    "DEMO-101": ("fanza,javbus,javdb", "javbus"),
    "FC2-PPV-1234567": ("javdb,javarch", "javarch"),
}
STATION = "https://fixture.libredmm.example"
VARIANT_SOURCE = "DEMO-102.1080p.mkv"
VARIANT_TARGET = "DEMO-102~5678"
HEALTHY_SOURCE = "DEMO-103.1080p.mkv"
PENDING_SOURCE = "QUEUE-101.1080p.mkv"
GROUPED_TARGET_IDS = ("DEMO-101", "DEMO-103", "FC2-PPV-1234567")


def configure(document, provider_id="javinfo-multi", *, catalog_prefix=False):
    document["metadataPolicies"].append(
        {
            "id": "catalog",
            "name": "Catalog lookup",
            "providerId": provider_id,
            "mediaQueryType": "movie",
        }
    )
    document["namingPolicies"].append(
        {
            "id": "catalog",
            "name": "Catalog naming",
            "mediaTypeMode": "movie",
            "directoryTemplate": "{provider_id}",
            "filenameTemplate": "{provider_id}.{ext}",
        }
    )
    if catalog_prefix:
        document["classificationPolicies"].append(
            {
                "id": "catalog",
                "name": "Catalog classification",
                "rules": [
                    {"id": "catalog-folder", "conditions": {}, "result": {"path": ["JAV"]}},
                    {
                        "id": "legacy-group",
                        "name": "Legacy group",
                        "priority": 84,
                        "enabled": False,
                        "conditions": {"mediaType": ["movie"], "genres": ["Documentary"]},
                        "result": {"path": ["Legacy "], "groupByCatalogPrefix": True},
                    },
                ],
            }
        )
    document["recognitionConfigurations"].append(
        {
            "id": "jav-fixture",
            "name": "Catalog test",
            "metadataPolicy": "catalog",
            "namingPolicy": "catalog",
            "classificationPolicy": "catalog" if catalog_prefix else "A",
            "organizePolicy": "A",
            "mediaLibraryId": "movies",
            "matches": [
                {
                    "id": "jav-fixture-directory",
                    "priority": 999,
                    "condition": {"field": "path", "operator": "contains", "value": "/Catalog/"},
                }
            ],
        }
    )


def libre_response(request, calls):
    assert request.method == "GET" and not request.url.params
    assert "x-javinfo-key" not in request.headers
    code = request.url.path.removeprefix("/api/v1/movies/")
    calls.append({"libredmm": code})
    if code == "DEMO-102":
        return httpx.Response(
            200,
            json={
                "code": code,
                "works": [
                    {
                        "code": f"{code}~1234",
                        "title": "First synthetic cut",
                        "release_date": "2020-01-02",
                    },
                    {
                        "code": VARIANT_TARGET,
                        "title": "Second synthetic cut",
                        "release_date": "2021-01-02",
                    },
                ],
            },
        )
    if code in ("DEMO-101", "DEMO-103", VARIANT_TARGET):
        return httpx.Response(
            200,
            json={
                "movie": {
                    "code": code.partition("~")[0],
                    "pseudo_code": code,
                    "title": f"Synthetic {code}",
                    "release_date": "2021-01-02",
                    "genres": [{"id": 1, "name": "Action"}],
                },
            },
        )
    if code == "QUEUE-101":
        return httpx.Response(202, headers={"Retry-After": "60"}, json={"err": "queued"})
    return httpx.Response(
        404, json={"title": "Not Found", "status": 404, "detail": "movie not found"}
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4196)
    parser.add_argument("--libredmm", action="store_true")
    parser.add_argument("--catalog-prefix", action="store_true")
    args = parser.parse_args()
    calls = []
    config = JavinfoConfig("synthetic-browser-key")
    os.environ["JAVINFO_API_KEY"] = config.api_key
    source_files = (
        (*SOURCE_FILES, VARIANT_SOURCE, HEALTHY_SOURCE, PENDING_SOURCE)
        if args.libredmm
        else SOURCE_FILES
    )
    target_ids = (*CATALOG_HITS, VARIANT_TARGET) if args.libredmm else tuple(CATALOG_HITS)
    if args.catalog_prefix:
        source_files = tuple(f"{code}.1080p.mkv" for code in GROUPED_TARGET_IDS)
        target_ids = GROUPED_TARGET_IDS

    def respond(request):
        if args.libredmm and request.url.host == "fixture.libredmm.example":
            return libre_response(request, calls)
        if request.headers.get("x-javinfo-key") != config.api_key:
            return httpx.Response(401)
        if request.url.path == "/profile":
            calls.append({"probe": "profile"})
            return httpx.Response(200, json={"balance": 1, "rpm": 15, "hasPaid": True})
        if request.url.path != "/movie":
            return httpx.Response(404)
        params = dict(request.url.params)
        calls.append(params)
        code = params.get("q")
        hit = CATALOG_HITS.get(code)
        if hit is None or params.get("providers") != hit[0]:
            return httpx.Response(404)
        return httpx.Response(
            200,
            json={
                "source": hit[1],
                "result": {
                    "dvdId": code,
                    "titleEn": f"Synthetic {code}",
                    "releaseDate": "2021-01-02",
                    "categories": ["Action"],
                },
            },
        )

    with (
        TemporaryDirectory(prefix="mediaflow-jav-browser-") as temp,
        httpx.Client(transport=httpx.MockTransport(respond)) as client,
    ):
        root = Path(temp)
        database = root / "browser.sqlite3"
        provider_id = "libredmm-javinfo" if args.libredmm else "javinfo-multi"
        repository, managed = inventory.build_managed_state(
            database,
            root,
            document_mutator=lambda document: configure(
                document, provider_id, catalog_prefix=args.catalog_prefix
            ),
        )
        source = root / "source" / "Catalog"
        source.mkdir()
        for filename in source_files:
            file = source / filename
            file.write_bytes(filename.encode())
            now = time.time() - 86400
            os.utime(file, (now, now))
        session = JavinfoSession(config, HttpxTransport(config, client=client))
        providers = [JavinfoProvider(session, provider_id) for provider_id in JAVINFO_CATALOGS]
        if args.libredmm:

            def libre_session(config):
                assert config.base_url == STATION
                return LibreDmmSession(config, HttpxTransport(config, client=client))

            with (
                patch(
                    "mediaflow.infrastructure.metadata_provider_bootstrap.LibreDmmSession",
                    side_effect=libre_session,
                ),
                patch(
                    "mediaflow.infrastructure.metadata_provider_bootstrap.JavinfoSession",
                    return_value=session,
                ),
            ):
                libre_ids = ("libredmm", "libredmm-javinfo")
                registry = metadata_provider_registry_from_environment(
                    libre_ids,
                    environ={"LIBREDMM_BASE_URL": STATION, "JAVINFO_API_KEY": config.api_key},
                )
            providers.extend(registry.resolve(provider_id) for provider_id in libre_ids)
        managed = replace(
            managed,
            metadata_registry=MetadataProviderRegistry(
                (
                    managed.metadata_registry.resolve("tmdb"),
                    *providers,
                )
            ),
        )
        inventory.STATE = inventory.AppState(
            database,
            repository=repository,
            managed=managed,
            api=inventory.build_api(repository, managed=managed),
        )

        def target_path(code):
            base = root / "destination" / "Movies"
            directory = (
                base / "JAV" / code.partition("-")[0]
                if args.catalog_prefix
                else base / "Movies" / "Action" / code
            )
            return directory / f"{code}.mkv"

        def application(environ, start_response):
            if environ["PATH_INFO"] == "/__harness__/catalog-state":
                body = json.dumps(
                    {
                        "calls": calls,
                        "sources": [name for name in source_files if (source / name).is_file()],
                        "targets": [code for code in target_ids if target_path(code).is_file()],
                    }
                ).encode()
                start_response("200 OK", [("Content-Type", "application/json")])
                return [body]
            return inventory.application(environ, start_response)

        with make_server(
            "127.0.0.1",
            args.port,
            application,
            server_class=inventory.ThreadingWSGIServer,
            handler_class=inventory.QuietHandler,
        ) as server:
            try:
                server.serve_forever()
            finally:
                repository.close()
                managed.configuration_repository.close()


if __name__ == "__main__":
    main()
