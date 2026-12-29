"""Current configuration-input rules for newly submitted documents.

A managed revision is immutable: a document that was accepted before this
module existed keeps being readable through the historical loader.  A *new*
submission, however, must use the current spelling.  This boundary rejects the
retired spellings that used to be silently accepted or ignored, while allowing
an unchanged historical object to travel through an unrelated edit so the
operator's existing destination, rule or pin is not rewritten by a cosmetic
save.

The rule is deliberately object-scoped:

* a legacy object that is byte-for-byte the same as the object in the supplied
  baseline is historical data being carried forward;
* a new object, or any changed object, may not contain a retired field;
* authority fields (``api.tokenEnv``) are never carried into a new submission,
  because that would mint an implicit administrator.

Only pure input parsing lives here.  It never reads the database, constructs a
Storage/Provider, validates references or writes anything.
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from mediaflow.domain.classification import CLASSIFICATION_RESULT_FIELDS
from mediaflow.domain.configuration_integrity import MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION
from mediaflow.domain.input_validation import InputIssue, InputValidationError

#: Provider connection fields that used to live directly on a Storage object.
#: ``storages[*].options`` is the current location.
_STORAGE_OPTION_FIELDS = frozenset(
    {
        "tokenEnv",
        "baseUrl",
        "usernameEnv",
        "passwordEnv",
        "host",
        "share",
        "domain",
        "port",
        "operationTimeout",
        "accessKeyEnv",
        "secretKeyEnv",
        "sessionTokenEnv",
        "bucket",
        "endpoint",
        "region",
        "forcePathStyle",
        "connectTimeout",
        "requestTimeout",
        "maxConcurrency",
        "maxRetries",
        "pageSize",
        "multipartThreshold",
        "multipartPartSize",
    }
)

_NAMING_LEGACY_FIELDS = frozenset(
    {
        "movieDirectoryTemplate",
        "movieFileTemplate",
        "tvSeriesDirectoryTemplate",
        "tvSeasonDirectoryTemplate",
        "tvEpisodeFileTemplate",
    }
)


def reject_retired_system_paths(document: object, *, baseline: object = None) -> None:
    if not isinstance(document, Mapping):
        return
    base = baseline if isinstance(baseline, Mapping) else {}
    for field in ("cachePath", "logPath", "exportPath"):
        if field in document and (field not in base or document[field] != base[field]):
            raise InputValidationError(InputIssue.RETIRED_SYSTEM_PATHS)


def reject_retired_configuration_input(document: object, *, baseline: object = None) -> None:
    """Reject a retired spelling in newly submitted configuration.

    ``baseline`` is the exact document the submission is derived from (the
    current Draft for an edit, the Active base for validation/activation, or
    ``None`` for an import).  It is used only to recognise an unchanged
    historical object; it never supplies values to the submitted document.
    """

    if not isinstance(document, Mapping):
        return
    base = baseline if isinstance(baseline, Mapping) else {}

    _reject_authority(document, base)
    reject_retired_system_paths(document, baseline=base)

    automation = document.get("automation")
    if isinstance(automation, Mapping):
        base_automation = base.get("automation")
        base_automation = base_automation if isinstance(base_automation, Mapping) else {}
        for field in ("taskDefinitions", "staleJobAgeSeconds", "schedules"):
            if field in automation and automation.get(field) != base_automation.get(field):
                if field == "taskDefinitions":
                    raise ValueError(
                        "automation.taskDefinitions is retired; use the root "
                        "automationTaskDefinitions section"
                    )
                if field == "staleJobAgeSeconds":
                    raise ValueError(
                        "automation.staleJobAgeSeconds is retired and has no replacement setting"
                    )
                raise ValueError("automation.schedules is retired; use automationTaskDefinitions")

    notifications = document.get("notifications")
    if isinstance(notifications, Mapping) and "webhooks" in notifications:
        base_notifications = base.get("notifications")
        base_notifications = base_notifications if isinstance(base_notifications, Mapping) else {}
        if notifications.get("webhooks") != base_notifications.get("webhooks"):
            raise ValueError("notifications.webhooks is retired; use the root webhooks section")

    _reject_storage_fields(document, base)
    _reject_simple_section_fields(
        document,
        base,
        section="resourceLibraries",
        fields={"rootPath": "displayRootPath (display) and storagePath (Storage-relative)"},
    )
    _reject_simple_section_fields(
        document,
        base,
        section="metadataPolicies",
        fields={"mediaType": "mediaQueryType"},
    )
    _reject_simple_section_fields(
        document,
        base,
        section="organizePolicies",
        fields={"overwrite": "conflictStrategy"},
    )
    _reject_simple_section_fields(
        document,
        base,
        section="namingPolicies",
        fields={field: field for field in _NAMING_LEGACY_FIELDS},
    )
    if document.get("version") == MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION:
        _check_classification_rules(document)
    _reject_webhook_events(document, base)


def _reject_authority(document: Mapping[str, Any], baseline: Mapping[str, Any]) -> None:
    api = document.get("api")
    if not isinstance(api, Mapping):
        return
    if "tokenEnv" in api:
        raise InputValidationError(InputIssue.RETIRED_TOKEN_ENV)
    if "principals" not in api:
        return
    base_api = baseline.get("api")
    base_api = base_api if isinstance(base_api, Mapping) else {}
    # An immutable historical Active carries the deployment authority it was
    # published with. Carrying that exact object forward unchanged stays valid
    # for read compatibility, but a new submission may not introduce, edit or
    # keep an independently supplied principal list: current deployments
    # create Web accounts through the host one-time setup code.
    if isinstance(base_api, Mapping) and _principal_identity(
        api.get("principals")
    ) == _principal_identity(base_api.get("principals")):
        return
    raise InputValidationError(InputIssue.RETIRED_PRINCIPALS)


def _principal_identity(value: object):
    """The deployment-authority identity of one principal list.

    A stored first-setup document may spell the default ``enabled: true``
    explicitly while the bootstrap object omits it. That is the same authority,
    not a new principal declaration, so the comparison uses only the stable
    identity fields and the effective enabled state.
    """

    if not isinstance(value, list):
        return None
    identity = []
    for item in value:
        if not isinstance(item, Mapping):
            return value
        identity.append(
            (
                item.get("id"),
                item.get("tokenEnv"),
                tuple(item.get("roles", ())),
                bool(item.get("enabled", True)),
            )
        )
    return tuple(identity)


def _reject_storage_fields(document: Mapping[str, Any], base: Mapping[str, Any]) -> None:
    for item, previous in _paired_objects(document, base, "storages"):
        legacy = _STORAGE_OPTION_FIELDS.intersection(item)
        if legacy and (previous is None or item != previous):
            raise InputValidationError(
                InputIssue.RETIRED_STORAGE_FIELDS,
                f"storages[{item.get('id', '?')}].{sorted(legacy)[0]} is retired; "
                "put provider connection fields under Storage.options",
            )


def _reject_simple_section_fields(
    document: Mapping[str, Any],
    base: Mapping[str, Any],
    *,
    section: str,
    fields: Mapping[str, str],
) -> None:
    for item, previous in _paired_objects(document, base, section):
        present = fields.keys() & item.keys()
        if present and (previous is None or item != previous):
            field = sorted(present)[0]
            raise ValueError(
                f"{section}[{item.get('id', '?')}].{field} is retired; use {fields[field]}"
            )


def _check_classification_rules(document: Mapping[str, Any]) -> None:
    for index, policy in enumerate(_list(document.get("classificationPolicies"))):
        if not isinstance(policy, Mapping):
            continue
        rules_path = f"classificationPolicies[{index}].rules"
        rules = policy.get("rules")
        if not isinstance(rules, list):
            raise InputValidationError(
                InputIssue.CLASSIFICATION_RULES_ARRAY, f"{rules_path} must be an array"
            )
        for rule_index, rule in enumerate(rules):
            if not isinstance(rule, Mapping):
                raise InputValidationError(
                    InputIssue.CLASSIFICATION_RULE_OBJECT,
                    f"{rules_path}[{rule_index}] must be an object",
                )
            result = rule.get("result")
            if (
                not isinstance(result, Mapping)
                or "path" not in result
                or result.keys() - CLASSIFICATION_RESULT_FIELDS
            ):
                raise InputValidationError(
                    InputIssue.CLASSIFICATION_RULE_RESULT,
                    f"{rules_path}[{rule_index}].result requires path and accepts only "
                    "groupByCatalogPrefix as an additional field",
                )


def _webhook_sections(document: Mapping[str, Any]):
    """Yield every Webhook item list in one document, current spelling first."""

    root = document.get("webhooks")
    if isinstance(root, list):
        yield root
    notifications = document.get("notifications")
    if isinstance(notifications, Mapping):
        nested = notifications.get("webhooks")
        if isinstance(nested, list):
            yield nested


def _reject_webhook_events(document: Mapping[str, Any], base: Mapping[str, Any]) -> None:
    accepted = {
        str(item.get("id")): item
        for section in _webhook_sections(base)
        for item in section
        if isinstance(item, Mapping)
    }
    for section in _webhook_sections(document):
        for webhook in section:
            if not isinstance(webhook, Mapping):
                continue
            events = webhook.get("events")
            if not isinstance(events, list) or not any(
                isinstance(event, str) and event.startswith("job.") for event in events
            ):
                continue
            # An accepted definition that is carried forward unchanged keeps
            # its Task lifecycle meaning when the Active snapshot is read; only
            # a submitted change has to adopt the current event names.
            if accepted.get(str(webhook.get("id"))) == webhook:
                continue
            raise ValueError(
                f"Webhook {webhook.get('id', '?')} uses a retired job.* event; "
                "use task.completed, task.failed, task.cancelled or schedule.emitted"
            )


def _paired_objects(document: Mapping[str, Any], base: Mapping[str, Any], section: str):
    previous = {
        str(item.get("id")): item for item in _list(base.get(section)) if isinstance(item, Mapping)
    }
    for item in _list(document.get(section)):
        if isinstance(item, Mapping):
            yield item, previous.get(str(item.get("id")))


def _list(value: object) -> list:
    return copy.deepcopy(value) if isinstance(value, list) else []


__all__ = ["reject_retired_configuration_input", "reject_retired_system_paths"]
