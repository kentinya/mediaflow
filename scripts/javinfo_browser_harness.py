#!/usr/bin/env python3
"""Real Files/Worker journey with a synthetic javinfo HTTP transport."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from wsgiref.simple_server import make_server

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mediaflow.application.metadata import MetadataProviderRegistry  # noqa: E402
from mediaflow.infrastructure.javinfo import JavinfoConfig, JavinfoProvider  # noqa: E402
from mediaflow.infrastructure.tmdb import HttpxTransport  # noqa: E402
from scripts import operations_inventory_harness as inventory  # noqa: E402

SOURCE_FILES = ("DEMO-101.1080p.mkv", "DEMO-102.1080p.mkv")
CODES = ("DEMO-101", "DEMO-103")


def configure(document):
    document["metadataPolicies"].append(
        {
            "id": "catalog",
            "name": "Catalog lookup",
            "providerId": "javinfo",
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
    document["recognitionConfigurations"].append(
        {
            "id": "jav-fixture",
            "name": "Catalog test",
            "metadataPolicy": "catalog",
            "namingPolicy": "catalog",
            "classificationPolicy": "A",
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4196)
    args = parser.parse_args()
    calls = []
    config = JavinfoConfig("synthetic-browser-key")

    def respond(request):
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
        if code not in CODES or params.get("providers") != "fanza":
            return httpx.Response(404)
        return httpx.Response(
            200,
            json={
                "source": "fanza",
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
        repository, managed = inventory.build_managed_state(
            database, root, document_mutator=configure
        )
        source = root / "source" / "Catalog"
        source.mkdir()
        for filename in SOURCE_FILES:
            file = source / filename
            file.write_bytes(filename.encode())
            now = time.time() - 86400
            os.utime(file, (now, now))
        provider = JavinfoProvider(config, HttpxTransport(config, client=client))
        managed = replace(
            managed,
            metadata_registry=MetadataProviderRegistry(
                (managed.metadata_registry.resolve("tmdb"), provider)
            ),
        )
        inventory.STATE = inventory.AppState(
            database,
            repository=repository,
            managed=managed,
            api=inventory.build_api(repository, managed=managed),
        )

        def application(environ, start_response):
            if environ["PATH_INFO"] == "/__harness__/catalog-state":
                body = json.dumps(
                    {
                        "calls": calls,
                        "sources": [name for name in SOURCE_FILES if (source / name).is_file()],
                        "targets": [
                            code
                            for code in CODES
                            if (
                                root
                                / "destination"
                                / "Movies"
                                / "Movies"
                                / "Action"
                                / code
                                / f"{code}.mkv"
                            ).is_file()
                        ],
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
