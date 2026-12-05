"""Recognition configuration reads from one immutable Rules snapshot.

During Slice 61.1 the underlying publication shape is unchanged. Keep this
intermediate composition here, outside Web and the recognition engine, so the
canonical aggregate can replace it without changing the read contract.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TypedDict

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.configuration_management import RuntimeSnapshotUnavailable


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
        for item in ConfigurationObjectService._canonical_objects(document, "recognitionTypes")
    ]


def recognition_configuration_detail(
    document: Mapping[str, object], object_id: str
) -> dict[str, object]:
    objects = ConfigurationObjectService._canonical_objects
    subject = next(
        (item for item in objects(document, "recognitionTypes") if item["id"] == object_id),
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
        for rule in objects(document, "recognitionRules")
        if rule.get("outputRecognitionType") == object_id
    ]
    bindings = [
        binding
        for binding in objects(document, "recognitionTypePolicies")
        if binding.get("recognitionType") == object_id and binding.get("enabled", True) is True
    ]
    binding = bindings[0] if len(bindings) == 1 else {}
    policies = {}
    for field, section in (
        ("metadataPolicy", "metadataPolicies"),
        ("namingPolicy", "namingPolicies"),
        ("classificationPolicy", "classificationPolicies"),
        ("organizePolicy", "organizePolicies"),
    ):
        policy_id = binding.get(field)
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
        "bindingState": "ambiguous" if len(bindings) > 1 else "bound" if binding else "unbound",
        "policies": policies,
        "destination": _destination(document, binding.get("classificationPolicy")),
    }


def _destination(
    document: Mapping[str, object], classification_policy_id: object
) -> dict[str, object]:
    objects = ConfigurationObjectService._canonical_objects
    if not classification_policy_id:
        return {"state": "unconfigured", "library": None}
    policy = next(
        (
            item
            for item in objects(document, "classificationPolicies")
            if item["id"] == classification_policy_id
        ),
        None,
    )
    if policy is None or policy.get("enabled", True) is not True:
        return {"state": "unavailable", "library": None}
    rules = policy.get("rules")
    if not isinstance(rules, list):
        return {"state": "unavailable", "library": None}
    targets: set[str] = set()
    for rule in rules:
        if not isinstance(rule, Mapping):
            return {"state": "unavailable", "library": None}
        if rule.get("enabled", True) is not True:
            continue
        result = rule.get("result")
        target = result.get("mediaLibraryId") if isinstance(result, Mapping) else None
        if not isinstance(target, str) or not target:
            return {"state": "unavailable", "library": None}
        targets.add(target)
    if not targets:
        return {"state": "unconfigured", "library": None}
    if len(targets) != 1:
        return {"state": "ambiguous", "library": None}
    target = next(iter(targets))
    library = next(
        (item for item in objects(document, "mediaLibraries") if item["id"] == target),
        None,
    )
    if library is None or library.get("enabled", True) is not True:
        return {"state": "unavailable", "library": None}
    root_path = library.get("rootPath", "")
    if not isinstance(root_path, str):
        return {"state": "unavailable", "library": None}
    return {
        "state": "available",
        "library": {**_row(library), "rootPath": root_path},
    }
