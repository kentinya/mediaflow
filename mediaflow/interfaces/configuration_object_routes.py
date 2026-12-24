"""HTTP routes for revision-scoped configuration object management."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.domain.configuration_management import (
    ConfigurationObjectKind,
    ManagedConfigurationRevision,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_permission,
)
from mediaflow.interfaces.webhook_publication import WebhookPublication


class ConfigurationObjectRoutes:
    def __init__(
        self,
        *,
        configuration_objects: ConfigurationObjectService | None,
        publish_configuration_object: Callable[..., ManagedConfigurationRevision],
        refresh_configuration_binding: Callable[[], object],
        webhook_publication: WebhookPublication,
        test_webhook: Callable[[str, str, dict, Callable, ResolvedApiPrincipal], list[bytes]],
    ) -> None:
        self._configuration_objects = configuration_objects
        self._publish_configuration_object = publish_configuration_object
        self._refresh_configuration_binding = refresh_configuration_binding
        self._webhook_publication = webhook_publication
        self._test_webhook = test_webhook

    def dispatch(
        self,
        path: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
    ) -> list[bytes] | None:
        if method == "GET":
            if not path:
                return self._overview(start_response, principal, revision_id)
            if path == ["storages"]:
                return self._storages(start_response, principal, revision_id)
            if len(path) == 2 and path[0] == "storages":
                return self._storage(start_response, principal, revision_id, path[1])
        if method == "POST":
            if len(path) == 1:
                return self._create(environ, start_response, principal, revision_id, path[0])
            if len(path) == 3 and path[2] in {"copy", "enable", "disable"}:
                return self._change_lifecycle(
                    environ, start_response, principal, revision_id, *path
                )
            if len(path) == 3 and path[0] == "webhooks" and path[2] == "test":
                return self._test_webhook(revision_id, path[1], environ, start_response, principal)
        if len(path) == 2:
            if method == "PUT":
                return self._update(environ, start_response, principal, revision_id, *path)
            if method == "DELETE":
                return self._remove(environ, start_response, principal, revision_id, *path)
        return None

    def _overview(
        self, start_response: Callable, principal: ResolvedApiPrincipal, revision_id: str
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        return json_response(
            start_response,
            200,
            self._configuration_objects.revision_detail(revision_id),
        )

    def _storages(
        self, start_response: Callable, principal: ResolvedApiPrincipal, revision_id: str
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        detail = self._configuration_objects.revision_detail(revision_id)
        items = detail["objects"]["storages"]
        return json_response(
            start_response,
            200,
            {
                **detail,
                "items": items,
                "total": len(items),
            },
        )

    def _storage(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        object_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.READ)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        detail = self._configuration_objects.revision_detail(revision_id)
        storage = next(
            (item for item in detail["objects"]["storages"] if item.get("id") == object_id),
            None,
        )
        if storage is None:
            raise LookupError(f"storages {object_id!r} was not found")
        return json_response(
            start_response,
            200,
            {**detail, "storage": storage},
        )

    def _create(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        family: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        kind = self._configuration_object_kind(family)
        document = read_json_object(environ)
        webhook_kind = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
        allowed = (
            {"object", "expectedVersion", "testEvidenceId", "submissionId"}
            if webhook_kind
            else {"object", "expectedVersion"}
        )
        if set(document).difference(allowed) or not {"object", "expectedVersion"} <= set(document):
            raise ValueError("configuration object mutation requires object and expectedVersion")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        value = document["object"]
        if not isinstance(value, dict):
            raise ValueError("configuration object must be an object")
        if kind is ConfigurationObjectKind.STORAGE:
            # The inspect response is safe to round-trip through edit.  These
            # two fields are projection metadata, not persisted Storage input.
            value = {
                key: item
                for key, item in value.items()
                if key not in {"editability", "secretReadiness"}
            }
        elif kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            # Readiness and structural-validity are projection metadata that
            # reflect the current process environment; they are never input.
            value = {
                key: item
                for key, item in value.items()
                if key
                not in {
                    "secretReadiness",
                    "structuralValid",
                    "validationError",
                }
            }
        submission_id = None
        if webhook_kind:
            webhook_id = value.get("id")
            if not isinstance(webhook_id, str) or not webhook_id:
                raise ValueError("Webhook definition requires a non-empty id")
            revision, submission_id = self._webhook_publication.publish_object(
                document=document,
                expected=expected,
                value=value,
                source_revision_id=revision_id,
                principal=principal,
                webhook_id=webhook_id,
                action="create",
            )
        else:
            revision = self._publish_configuration_object(
                kind,
                object_id=None,
                value=value,
                expected_version=expected,
                actor=principal.principal_id,
                action="save",
                source_revision_id=revision_id,
            )
        if not webhook_kind:
            self._refresh_configuration_binding()
        response = revision.summary()
        response["publishedFromRevisionId"] = revision_id
        response["publishedFromVersion"] = expected
        if submission_id is not None:
            response["submissionId"] = submission_id
        if kind is ConfigurationObjectKind.STORAGE:
            response["storage"] = self._configuration_objects.storage_write_projection(
                revision, value["id"]
            )
        elif kind is ConfigurationObjectKind.SCHEDULE:
            values = revision.document.get("automationTaskDefinitions", [])
            if values:
                response["automationTaskDefinition"] = values[-1]
        elif kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            values = revision.document.get("webhooks", [])
            if values:
                response["webhook"] = values[-1]
        return json_response(start_response, 200, response)

    def _change_lifecycle(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        family: str,
        object_id: str,
        action: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        kind = self._configuration_object_kind(family)
        webhook_kind = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
        document = read_json_object(environ)
        expected = document.get("expectedVersion")
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        label = family[:-1] if family.endswith("s") else family
        submission_id = None
        if action == "copy":
            webhook_copy = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
            allowed = {"expectedVersion", "newId", "id", "newName", "name"}
            if webhook_copy:
                # The editable copy card submits the reviewed definition
                # beside the exact source identity it was read from.
                allowed |= {"object", "submissionId"}
            if set(document).difference(allowed):
                raise ValueError(f"{label} copy fields are invalid")
            new_id = document.get("newId", document.get("id"))
            new_name = document.get("newName", document.get("name"))
            if new_id is not None and not isinstance(new_id, str):
                raise ValueError(f"{label} copied id must be a string")
            if new_name is not None and not isinstance(new_name, str):
                raise ValueError(f"{label} copied name must be a string")
            copy_value = document.get("object") if webhook_copy else None
            if webhook_copy and copy_value is not None and not isinstance(copy_value, dict):
                raise ValueError("Webhook copy object must be an object")
            if copy_value is not None:
                copy_value = {
                    key: item
                    for key, item in copy_value.items()
                    if key not in {"secretReadiness", "structuralValid", "validationError"}
                }
                if new_id is None and isinstance(copy_value.get("id"), str):
                    new_id = copy_value["id"]
            submission_id = document.get("submissionId") if webhook_copy else None
            if submission_id is not None and (
                not isinstance(submission_id, str) or not submission_id.strip()
            ):
                raise ValueError("submissionId must be a non-empty string")
            if not webhook_copy:
                # Every other object kind keeps its historical copy command,
                # including its own runtime-binding publication path.
                revision = self._publish_configuration_object(
                    kind,
                    object_id=object_id,
                    value=None,
                    expected_version=expected,
                    actor=principal.principal_id,
                    action="copy",
                    new_object_id=new_id,
                    new_name=new_name,
                    source_revision_id=revision_id,
                )
            else:
                revision = self._webhook_publication.publish_form(
                    action="copy",
                    object_id=object_id,
                    value=None,
                    copy_fields=copy_value,
                    new_object_id=new_id,
                    new_name=new_name if copy_value is None else None,
                    expected_version=expected,
                    source_revision_id=revision_id,
                    actor=principal.principal_id,
                    submission_id=submission_id,
                    target_id=new_id,
                )
        elif webhook_kind:
            # The Webhook enable/disable command keeps its historical
            # request shape and adds only the optional operator request
            # identity, so a lost receipt is reconciled by this exact
            # request instead of by the resulting enabled state.
            allowed = {"expectedVersion", "submissionId"}
            if set(document).difference(allowed):
                raise ValueError("Webhook enable/disable fields are invalid")
            revision, submission_id = self._webhook_publication.publish_object(
                document=document,
                expected=expected,
                value=None,
                source_revision_id=revision_id,
                principal=principal,
                webhook_id=object_id,
                action=action,
            )
        else:
            if set(document) != {"expectedVersion"}:
                raise ValueError(f"{label} enable/disable requires expectedVersion")
            revision = self._publish_configuration_object(
                kind,
                object_id=object_id,
                value=None,
                expected_version=expected,
                actor=principal.principal_id,
                action=action,
                source_revision_id=revision_id,
            )
        if kind is not ConfigurationObjectKind.WEBHOOK_DEFINITION or action != "copy":
            self._refresh_configuration_binding()
        response = revision.summary()
        response["publishedFromRevisionId"] = revision_id
        response["publishedFromVersion"] = expected
        if webhook_kind and submission_id is not None:
            response["submissionId"] = submission_id
        section = ConfigurationObjectService._SECTIONS.get(kind, family)
        items = revision.document.get(section) if section in revision.document else None
        updated = None
        if items:
            updated = (
                items[-1]
                if action == "copy"
                else next((item for item in items if item.get("id") == object_id), None)
            )
        if kind is ConfigurationObjectKind.STORAGE:
            response["storage"] = updated
        elif kind is ConfigurationObjectKind.SCHEDULE:
            if updated is not None:
                response["automationTaskDefinition"] = updated
        elif updated is not None:
            response["object"] = updated
        return json_response(start_response, 200, response)

    def _update(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        family: str,
        object_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        kind = self._configuration_object_kind(family)
        document = read_json_object(environ)
        webhook_kind = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
        allowed = (
            {"object", "expectedVersion", "testEvidenceId", "submissionId"}
            if webhook_kind
            else {"object", "expectedVersion"}
        )
        if set(document).difference(allowed) or not {"object", "expectedVersion"} <= set(document):
            raise ValueError("configuration object update requires object and expectedVersion")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        value = document["object"]
        if not isinstance(value, dict):
            raise ValueError("configuration object must be an object")
        if kind is ConfigurationObjectKind.STORAGE:
            value = {
                key: item
                for key, item in value.items()
                if key not in {"editability", "secretReadiness"}
            }
        elif kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            value = {
                key: item
                for key, item in value.items()
                if key
                not in {
                    "secretReadiness",
                    "structuralValid",
                    "validationError",
                }
            }
        submission_id = None
        if webhook_kind:
            revision, submission_id = self._webhook_publication.publish_object(
                document=document,
                expected=expected,
                value=value,
                source_revision_id=revision_id,
                principal=principal,
                webhook_id=object_id,
                action="save",
            )
        else:
            revision = self._publish_configuration_object(
                kind,
                object_id=object_id,
                value=value,
                expected_version=expected,
                actor=principal.principal_id,
                action="save",
                source_revision_id=revision_id,
            )
        if not webhook_kind:
            self._refresh_configuration_binding()
        response = revision.summary()
        response["publishedFromRevisionId"] = revision_id
        response["publishedFromVersion"] = expected
        if submission_id is not None:
            response["submissionId"] = submission_id
        if kind is ConfigurationObjectKind.STORAGE:
            response["storage"] = self._configuration_objects.storage_write_projection(
                revision, object_id
            )
        elif kind is ConfigurationObjectKind.SCHEDULE:
            response["automationTaskDefinition"] = next(
                (
                    item
                    for item in revision.document.get("automationTaskDefinitions", [])
                    if item.get("id") == object_id
                ),
                None,
            )
        elif kind is ConfigurationObjectKind.WEBHOOK_DEFINITION:
            response["webhook"] = next(
                (
                    item
                    for item in revision.document.get("webhooks", [])
                    if item.get("id") == object_id
                ),
                None,
            )
        return json_response(start_response, 200, response)

    def _remove(
        self,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        revision_id: str,
        family: str,
        object_id: str,
    ) -> list[bytes]:
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
        if self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        kind = self._configuration_object_kind(family)
        webhook_kind = kind is ConfigurationObjectKind.WEBHOOK_DEFINITION
        document = read_json_object(environ)
        allowed = {"expectedVersion"} | ({"submissionId"} if webhook_kind else set())
        if not {"expectedVersion"} <= set(document) or set(document).difference(allowed):
            raise ValueError("configuration object deletion requires expectedVersion")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("configuration expectedVersion must be an integer")
        if webhook_kind:
            revision, submission_id = self._webhook_publication.publish_object(
                document=document,
                expected=expected,
                value=None,
                source_revision_id=revision_id,
                principal=principal,
                webhook_id=object_id,
                action="remove",
                delete=True,
            )
            self._refresh_configuration_binding()
            response = revision.summary()
            response["publishedFromRevisionId"] = revision_id
            response["publishedFromVersion"] = expected
            if submission_id is not None:
                response["submissionId"] = submission_id
            return json_response(start_response, 200, response)
        revision = self._publish_configuration_object(
            kind,
            object_id=object_id,
            value=None,
            expected_version=expected,
            actor=principal.principal_id,
            action="remove",
            delete=True,
            source_revision_id=revision_id,
        )
        self._refresh_configuration_binding()
        return json_response(start_response, 200, revision.summary())

    @staticmethod
    def _configuration_object_kind(value: str) -> ConfigurationObjectKind:
        mapping = {
            "storages": ConfigurationObjectKind.STORAGE,
            "resourceLibraries": ConfigurationObjectKind.RESOURCE_LIBRARY,
            "mediaLibraries": ConfigurationObjectKind.MEDIA_LIBRARY,
            "metadataPolicies": ConfigurationObjectKind.METADATA_POLICY,
            "namingPolicies": ConfigurationObjectKind.NAMING_POLICY,
            "classificationPolicies": ConfigurationObjectKind.CLASSIFICATION_POLICY,
            "organizePolicies": ConfigurationObjectKind.ORGANIZE_POLICY,
            "automationTaskDefinitions": ConfigurationObjectKind.SCHEDULE,
            "webhooks": ConfigurationObjectKind.WEBHOOK_DEFINITION,
        }
        try:
            return mapping[value]
        except KeyError as error:
            raise ValueError("unsupported guided configuration object kind") from error
