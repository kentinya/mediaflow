"""Read canonical object sections and Storage options from managed configuration."""

from __future__ import annotations

import copy
import os
from collections.abc import Mapping

from mediaflow.application.configuration_snapshot import (
    STORAGE_SECRET_ENV_FIELDS,
)


def is_canonical_object_id(value: object) -> bool:
    """The published identity one Active object section actually accepts.

    This is the exact rule ``canonical_objects`` applies to every stored
    object, so a reader can address any identity a published configuration
    carries instead of holding a second, narrower grammar.
    """

    return (
        isinstance(value, str)
        and bool(value.strip())
        and len(value) <= 64
        and not any(character in value for character in "/\\\x00")
    )


def canonical_objects(document: Mapping[str, object], section: str) -> list[dict[str, object]]:
    """Return the complete, validated object section from the managed Draft.

    Presentation limits and remote redaction must never become the source of a
    replacement section.  The managed document already has a bounded whole
    document size, so the canonical read is complete rather than paginated.
    """
    if section not in document:
        raise ValueError(f"{section} is missing")
    values = document[section]
    if not isinstance(values, list):
        raise ValueError(f"{section} must be an array")
    result: list[dict[str, object]] = []
    seen: set[str] = set()
    for index, value in enumerate(values):
        if not isinstance(value, Mapping):
            raise ValueError(f"{section}[{index}] must be an object")
        item = copy.deepcopy(dict(value))
        object_id = item.get("id")
        if not is_canonical_object_id(object_id):
            raise ValueError(f"{section}[{index}] has an invalid or missing id")
        if object_id in seen:
            raise ValueError(f"{section} contains duplicate id {object_id!r}")
        seen.add(object_id)
        result.append(item)
    return result


def storage_options(item: Mapping[str, object]) -> dict[str, object]:
    options = item.get("options")
    if isinstance(options, Mapping):
        return copy.deepcopy(dict(options))
    # Complete JSON bootstrap documents historically kept provider fields at
    # the Storage object level.  Project those fields into the same safe form
    # used by guided managed objects while retaining the canonical document.
    provider_fields = {field for fields in STORAGE_SECRET_ENV_FIELDS.values() for field in fields}
    provider_fields.update(
        {
            "baseUrl",
            "connectTimeout",
            "requestTimeout",
            "maxConcurrency",
            "maxRetries",
            "pageSize",
            "host",
            "share",
            "domain",
            "port",
            "operationTimeout",
            "bucket",
            "endpoint",
            "region",
            "forcePathStyle",
            "multipartThreshold",
            "multipartPartSize",
        }
    )
    return {field: copy.deepcopy(item[field]) for field in provider_fields if field in item}


def storage_secret_readiness(
    storage_type: str, options: Mapping[str, object]
) -> list[dict[str, object]]:
    readiness = []
    for field in STORAGE_SECRET_ENV_FIELDS.get(storage_type, ()):
        env_name = options.get(field)
        if not isinstance(env_name, str) or not env_name:
            continue
        readiness.append(
            {
                "field": field,
                "env": env_name,
                "state": "SET" if os.environ.get(env_name) else "UNSET",
            }
        )
    return readiness
