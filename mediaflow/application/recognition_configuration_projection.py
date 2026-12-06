"""Recognition configuration reads from one immutable Rules snapshot."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TypedDict

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.configuration_management import RuntimeSnapshotUnavailable
from mediaflow.infrastructure.strategy_user_configuration import RECOGNITION_REFERENCE_SECTIONS


class RecognitionConfigurationRow(TypedDict):
    id: str
    name: str
    enabled: bool


def _row(item: Mapping[str, object]) -> RecognitionConfigurationRow:
    name = item.get("name")
    return {
        "id": str(item["id"]),
        "name": name if isinstance(name, str) and name else str(item["id"]),
        "enabled": item.get("enabled", True) is True,
    }


def _condition_document(value: object) -> dict[str, object]:
    """Project the recognized condition fields, not arbitrary nested metadata."""
    if not isinstance(value, Mapping) or not isinstance(value.get("operator"), str):
        raise RuntimeSnapshotUnavailable("Rules condition cannot be read", reason="active_invalid")
    if "field" in value:
        operand = value.get("value")
        scalars = (str, int, float, bool, type(None))
        if not (
            isinstance(operand, scalars)
            or (isinstance(operand, list) and all(isinstance(item, scalars) for item in operand))
        ):
            raise RuntimeSnapshotUnavailable(
                "Rules condition operand cannot be read", reason="active_invalid"
            )
        result = {
            key: value[key]
            for key in ("field", "operator", "value", "caseSensitive")
            if key in value
        }
        return result
    children = value.get("children", [])
    if not isinstance(children, list):
        raise RuntimeSnapshotUnavailable("Rules condition cannot be read", reason="active_invalid")
    return {
        "operator": value["operator"],
        "children": [_condition_document(item) for item in children],
    }


def recognition_configuration_rows(
    document: Mapping[str, object],
) -> list[RecognitionConfigurationRow]:
    return [
        _row(item)
        for item in ConfigurationObjectService._canonical_objects(
            document, "recognitionConfigurations"
        )
    ]


def recognition_configuration_detail(
    document: Mapping[str, object], object_id: str
) -> dict[str, object]:
    objects = ConfigurationObjectService._canonical_objects
    subject = next(
        (
            item
            for item in objects(document, "recognitionConfigurations")
            if item["id"] == object_id
        ),
        None,
    )
    if subject is None:
        raise LookupError("Recognition configuration was not found in Active")

    matches = [
        {
            "id": rule["id"],
            "condition": _condition_document(rule.get("condition")),
            "priority": rule.get("priority", 0),
            "score": rule.get("score", 1),
            "stopOnMatch": rule.get("stopOnMatch", False),
            "enabled": rule.get("enabled", True),
        }
        for rule in subject["matches"]
    ]
    policies = {}
    for field, section in RECOGNITION_REFERENCE_SECTIONS.items():
        if field == "mediaLibraryId":
            continue
        policy_id = subject.get(field)
        policy = (
            next((item for item in objects(document, section) if item["id"] == policy_id), None)
            if policy_id
            else None
        )
        policies[field] = _row(policy) if policy is not None else None
    description = subject.get("description")
    return {
        **_row(subject),
        "description": description if isinstance(description, str) else "",
        "matches": matches,
        "bindingState": "bound" if all(policies.values()) else "unbound",
        "policies": policies,
        "destination": _destination(document, subject.get("mediaLibraryId")),
    }


def _destination(document: Mapping[str, object], target: object) -> dict[str, object]:
    if target is None:
        return {"state": "unconfigured", "library": None}
    objects = ConfigurationObjectService._canonical_objects
    library = next(
        (item for item in objects(document, "mediaLibraries") if item["id"] == target),
        None,
    )
    if library is None:
        return {"state": "unavailable", "library": None}
    root_path = library.get("rootPath", "")
    if not isinstance(root_path, str):
        return {"state": "unavailable", "library": None}
    return {
        "state": "available",
        "library": {**_row(library), "rootPath": root_path},
    }
