"""Notification Webhook and delivery routes over the shared application services."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs

from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.notification_delivery import NotificationDeliveryService
from mediaflow.application.webhook_test import WebhookTestService, webhook_events_supported
from mediaflow.domain.notification import NotificationDeliveryStatus, NotificationRepository
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.interfaces.api_http import (
    error_response,
    json_response,
    read_json_object,
    require_empty_query,
    require_permission,
)
from mediaflow.interfaces.operator_documents import (
    active_configuration_document,
    permission_unavailable_reason,
)
from mediaflow.interfaces.pagination import (
    CursorDirection,
    DecodedCursor,
    decode_directional_cursor,
    list_page,
    page_cursor,
    page_window,
    parse_bounded_limit,
)


class NotificationRoutes:
    """Serve Webhook projections, tests and durable delivery operations."""

    NOTIFICATION_DEFINITIONS_PAGE_LIMIT = 100

    def __init__(
        self,
        *,
        repository: NotificationRepository,
        configuration_service: ManagedConfigurationService | None,
        configuration_objects: ConfigurationObjectService | None,
        webhook_tests: WebhookTestService | None,
        notification_deliveries: NotificationDeliveryService,
        delivery_lease_seconds: Callable[[], float],
    ) -> None:
        self._repository = repository
        self._configuration_service = configuration_service
        self._configuration_objects = configuration_objects
        self._webhook_tests = webhook_tests
        self._notification_deliveries = notification_deliveries
        self._delivery_lease_seconds = delivery_lease_seconds

    def dispatch_deliveries(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes] | None:
        if method == "GET":
            if not parts:
                return self.list_deliveries(environ, start_response)
            if len(parts) == 1:
                return self.delivery(parts[0], environ, start_response, principal)
        if method == "POST" and len(parts) == 2 and parts[1] in {"requeue", "resolve-stale"}:
            return self.recover_delivery(parts[0], parts[1], environ, start_response, principal)
        return None

    def list_deliveries(self, environ: dict, start_response: Callable):
        limit, delivery_status, cursor = self._delivery_query(environ)
        scope = delivery_status.value if delivery_status else "all"
        values = list_page(
            lambda **kwargs: self._repository.list_deliveries(status=delivery_status, **kwargs),
            limit,
            cursor,
        )
        page, has_previous, has_next = page_window(values, limit, cursor)
        return json_response(
            start_response,
            200,
            {
                "limit": limit,
                "status": delivery_status.value if delivery_status else None,
                "previous_cursor": page_cursor(
                    "notification_deliveries",
                    page,
                    has_previous,
                    CursorDirection.PREVIOUS,
                    scope=scope,
                ),
                "next_cursor": page_cursor(
                    "notification_deliveries",
                    page,
                    has_next,
                    CursorDirection.NEXT,
                    scope=scope,
                ),
                "items": [
                    {
                        "deliveryId": item.delivery_id,
                        "webhookId": item.webhook_id,
                        "eventId": item.event_id,
                        "eventType": item.event_type.value,
                        "status": item.status.value,
                        "attempts": item.attempts,
                        "nextAttemptAt": item.next_attempt_at.isoformat(),
                        "createdAt": item.created_at.isoformat(),
                        "updatedAt": item.updated_at.isoformat(),
                        "deliveredAt": (
                            item.delivered_at.isoformat() if item.delivered_at else None
                        ),
                        "failureCategory": item.failure_category,
                        "responseStatus": item.response_status,
                    }
                    for item in page
                ],
            },
        )

    def delivery(
        self,
        delivery_id: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        # One bounded delivery detail projection.  The application service
        # derives lease/staleness, known effects, retry safety and the
        # explicitly available recovery actions; viewing never mutates.
        require_permission(principal, ApiPermission.READ)
        require_empty_query(environ, "notification delivery detail")
        return json_response(
            start_response,
            200,
            self._notification_deliveries.detail(
                delivery_id,
                lease_seconds=self._delivery_lease_seconds(),
            ),
        )

    def recover_delivery(
        self,
        delivery_id: str,
        action: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        # Explicit delivery recovery actions (dead-letter requeue and
        # expired-lease stale recovery).  Both are optimistic-concurrency
        # state transitions scoped to the exact delivery identity; they
        # never create a second row, never touch siblings and never mutate
        # Webhook definitions, configuration, Storage or media work.
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        require_empty_query(environ, "notification delivery recovery")
        document = read_json_object(environ)
        if set(document) != {"expectedStatus", "expectedUpdatedAt"}:
            raise ValueError("delivery recovery requires expectedStatus and expectedUpdatedAt")
        if action == "requeue":
            result = self._notification_deliveries.requeue_dead_letter(
                delivery_id,
                expected_status=document["expectedStatus"],
                expected_updated_at=document["expectedUpdatedAt"],
                lease_seconds=self._delivery_lease_seconds(),
                actor=principal.principal_id,
            )
        else:
            result = self._notification_deliveries.resolve_stale(
                delivery_id,
                expected_status=document["expectedStatus"],
                expected_updated_at=document["expectedUpdatedAt"],
                lease_seconds=self._delivery_lease_seconds(),
                actor=principal.principal_id,
            )
        return json_response(start_response, 200, result)

    def test_revision_webhook(
        self,
        revision_id: str,
        webhook_id: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        # Explicit bounded Webhook test against the exact managed revision.
        # It sends one signed request, never enqueues a delivery, never
        # retries and never mutates configuration, Storage or media work.
        require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
        if self._webhook_tests is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed Webhook test service is unavailable",
            )
        document = read_json_object(environ)
        if set(document) != {"expectedVersion", "expectedDigest"}:
            raise ValueError("Webhook test requires expectedVersion and expectedDigest")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("Webhook test expectedVersion must be an integer")
        if not isinstance(document["expectedDigest"], str):
            raise ValueError("Webhook test expectedDigest is required")
        result = self._webhook_tests.test(
            revision_id,
            webhook_id,
            expected_version=expected,
            expected_digest=document["expectedDigest"],
            actor=principal.principal_id,
        )
        return json_response(start_response, 200, result)

    def operations(
        self,
        parts: list[str],
        method: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ):
        """Serve operator Webhook and delivery documents and the explicit Webhook test."""

        if parts[3] == "deliveries":
            if method != "GET":
                return error_response(start_response, 405, "method_not_allowed", "GET required")
            if len(parts) != 5:
                return error_response(start_response, 404, "not_found", "route was not found")
            require_permission(principal, ApiPermission.READ)
            require_empty_query(environ, "operations notification delivery detail")
            return self._delivery_operator_detail(parts[4], start_response, principal)
        if parts[3] != "webhooks" or len(parts) > 6:
            return error_response(start_response, 404, "not_found", "route was not found")
        if len(parts) == 6 and method == "POST" and parts[5] == "test":
            require_permission(principal, ApiPermission.MANAGE_CONFIGURATION)
            require_permission(principal, ApiPermission.ACTIVATE_CONFIGURATION)
            return self._webhook_test(parts[4], environ, start_response, principal)
        if len(parts) == 6:
            # Retired draft/activate-draft commands are unknown entries, not
            # method variants of a supported route.
            return error_response(start_response, 404, "not_found", "route was not found")
        if method != "GET":
            return error_response(start_response, 405, "method_not_allowed", "GET required")
        require_permission(principal, ApiPermission.READ)
        if self._configuration_service is None or self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        if len(parts) == 4:
            limit, after = self._webhook_inventory_query(environ)
            return self._webhook_inventory(start_response, principal, limit=limit, after=after)
        if len(parts) == 5:
            require_empty_query(environ, "operations notification definition")
            return self._webhook_detail(parts[4], start_response, principal)
        return error_response(start_response, 404, "not_found", "route was not found")

    def _webhook_resolution(self, webhook_id: str, start_response: Callable):
        """Resolve a Webhook definition from the current published revision.

        Returns ``(active, raw)`` where ``raw`` is the bounded projected
        definition from the immutable Active configuration. Webhook
        definitions are published directly, so there is no open successor
        Draft to resolve. Returns the bounded 503 response when the
        configuration read fails (callers must return it unchanged); a
        definition that is not in the Active revision raises ``LookupError``
        exactly as the Automation resolution does.
        """

        if self._configuration_service is None or self._configuration_objects is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        try:
            active = self._configuration_service.active()
        except Exception:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed configuration service is unavailable",
            )
        raw = None
        if active is not None:
            projected = self._configuration_objects.revision_detail(active.revision_id)[
                "objects"
            ].get("webhooks", [])
            raw = next(
                (
                    item
                    for item in projected
                    if isinstance(item, dict) and item.get("id") == webhook_id
                ),
                None,
            )
        if raw is None:
            raise LookupError(f"webhooks {webhook_id!r} was not found")
        return active, raw

    @staticmethod
    def _webhook_publish_reason(principal: ResolvedApiPrincipal) -> str | None:
        """The one reason a definition mutation is unavailable, if any."""

        if ApiPermission.MANAGE_CONFIGURATION not in principal.permissions:
            return permission_unavailable_reason(
                False,
                ApiPermission.MANAGE_CONFIGURATION,
                "the connected API principal cannot manage Webhook Definitions",
            )
        if ApiPermission.ACTIVATE_CONFIGURATION not in principal.permissions:
            return permission_unavailable_reason(
                False,
                ApiPermission.ACTIVATE_CONFIGURATION,
                "the connected API principal cannot publish configuration changes",
            )
        return None

    def _webhook_actions(
        self,
        webhook_id: str,
        principal: ResolvedApiPrincipal,
        *,
        active,
    ) -> dict:
        """Backend-authoritative actions for one published Webhook document.

        Every mutation is bound to the exact published Active revision and
        requires both configuration-management and publication permission.
        The signed test is the one bounded probe; it never publishes.
        """

        publish_reason = self._webhook_publish_reason(principal)
        revision_id = active.revision_id if active is not None else None
        test_reason = publish_reason
        return {
            "detail": {
                "available": True,
                "reason": None,
                "method": "GET",
                "path": f"/api/operations/notifications/webhooks/{webhook_id}",
                "sideEffects": "none",
                "durableOutcome": None,
                "nextAction": "inspect the exact bounded Webhook definition state",
            },
            "test": {
                "available": test_reason is None,
                "reason": test_reason,
                "method": "POST",
                "path": f"/api/operations/notifications/webhooks/{webhook_id}/test",
                "sideEffects": "one_signed_test_request",
                "durableOutcome": (
                    "no durable change; only the bounded test outcome category is returned"
                ),
                "nextAction": (
                    "test the exact current form after reviewing its endpoint and secret readiness"
                ),
            },
            "edit": {
                "available": publish_reason is None,
                "reason": publish_reason,
                "method": "PUT",
                "path": (
                    f"/api/configuration/revisions/{revision_id}/objects/webhooks/{webhook_id}"
                    if revision_id is not None
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": (
                    "the definition is validated and published as the new "
                    "immutable Active configuration"
                ),
                "nextAction": "save the form to publish the definition",
            },
            "copy": {
                "available": publish_reason is None,
                "reason": publish_reason,
                "method": "POST",
                "path": (
                    f"/api/configuration/revisions/{revision_id}/objects/webhooks/{webhook_id}/copy"
                    if revision_id is not None
                    else None
                ),
                "sideEffects": "none",
                "durableOutcome": (
                    "a copied, disabled Webhook definition is validated and published "
                    "as the new immutable Active configuration"
                ),
                "nextAction": "open the disabled copy to edit it",
            },
            "enable": {
                "available": publish_reason is None,
                "reason": publish_reason,
                "method": "POST",
                "path": (
                    f"/api/configuration/revisions/{revision_id}/objects/"
                    f"webhooks/{webhook_id}/enable"
                    if revision_id is not None
                    else None
                ),
                "requiresConfirmation": True,
                "sideEffects": "none",
                "durableOutcome": (
                    "the definition is enabled in the new immutable Active configuration; "
                    "no notification is sent and no media work is created"
                ),
                "nextAction": "review the published state; the change is already effective",
            },
            "disable": {
                "available": publish_reason is None,
                "reason": publish_reason,
                "method": "POST",
                "path": (
                    f"/api/configuration/revisions/{revision_id}/objects/"
                    f"webhooks/{webhook_id}/disable"
                    if revision_id is not None
                    else None
                ),
                "requiresConfirmation": True,
                "sideEffects": "none",
                "durableOutcome": (
                    "the definition is disabled in the new immutable Active configuration; "
                    "no notification is sent and no media work is created"
                ),
                "nextAction": "review the published state; the change is already effective",
            },
            "delete": {
                "available": publish_reason is None,
                "reason": publish_reason,
                "method": "DELETE",
                "path": (
                    f"/api/configuration/revisions/{revision_id}/objects/webhooks/{webhook_id}"
                    if revision_id is not None
                    else None
                ),
                "requiresConfirmation": True,
                "sideEffects": "none",
                "durableOutcome": (
                    "the definition leaves the new immutable Active configuration; "
                    "existing deliveries and their recorded effects are retained"
                ),
                "nextAction": (
                    "review the current Webhook list; existing delivery records stay readable"
                ),
            },
        }

    def _webhook_operator_document(
        self,
        raw: dict,
        *,
        principal: ResolvedApiPrincipal,
        active,
    ) -> dict:
        """Bounded, digest-free V2 operator projection for one published definition."""

        webhook_id = str(raw.get("id", ""))
        operator = dict(raw)
        operator["activeConfiguration"] = active_configuration_document(active)
        operator["actions"] = self._webhook_actions(webhook_id, principal, active=active)
        return operator

    @classmethod
    def _webhook_inventory_query(cls, environ: dict) -> tuple[int, str | None]:
        """Parse the optional bounded continuation of the definitions list.

        No query keeps the complete first-page contract. The only accepted
        fields are one bounded ``limit`` and one ``after`` cursor naming an
        already-read definition; anything else is refused instead of ignored.
        """

        query = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(query).difference({"after", "limit"}) or any(
            len(value) != 1 for value in query.values()
        ):
            raise ValueError("operations notification definitions accepts after and limit once")
        limit = parse_bounded_limit(
            query.get("limit", [str(cls.NOTIFICATION_DEFINITIONS_PAGE_LIMIT)])[0],
            "operations notification definitions",
        )
        after = query.get("after", [None])[0]
        if after is not None and (not after or len(after) > 64 or "\0" in after):
            raise ValueError("operations notification definitions cursor is invalid")
        return limit, after

    def _webhook_inventory(
        self,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
        *,
        limit: int,
        after: str | None,
    ) -> list[bytes]:
        active = self._configuration_service.active()
        manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        activate_permitted = ApiPermission.ACTIVATE_CONFIGURATION in principal.permissions
        if active is None:
            if not manage:
                create_reason = permission_unavailable_reason(
                    False,
                    ApiPermission.MANAGE_CONFIGURATION,
                    "the connected API principal cannot create Webhook Definitions",
                )
            elif not activate_permitted:
                create_reason = permission_unavailable_reason(
                    False,
                    ApiPermission.ACTIVATE_CONFIGURATION,
                    "the connected API principal cannot publish configuration changes",
                )
            else:
                create_reason = (
                    "no Active configuration exists; managed configuration setup owns "
                    "the first publication"
                )
            return json_response(
                start_response,
                200,
                {
                    "activeConfiguration": None,
                    "items": [],
                    "total": 0,
                    "returned": 0,
                    "truncated": False,
                    "hasMore": False,
                    "nextAfter": None,
                    "supportedEvents": list(webhook_events_supported()),
                    "actions": {
                        "create": {
                            "available": False,
                            "reason": create_reason,
                            "method": "POST",
                            "path": None,
                            "sideEffects": "none",
                            "durableOutcome": "none",
                            "nextAction": (
                                "complete managed configuration setup, then create and "
                                "apply Webhook definitions"
                            ),
                        },
                    },
                },
            )
        detail = self._configuration_objects.revision_detail(active.revision_id)
        all_items = sorted(
            (value for value in detail["objects"].get("webhooks", []) if isinstance(value, dict)),
            key=lambda value: str(value.get("id", "")),
        )
        start = 0
        if after is not None:
            start = next(
                (index + 1 for index, value in enumerate(all_items) if value.get("id") == after),
                -1,
            )
            if start < 0:
                raise ValueError("operations notification definitions cursor is not in the Active")
        active_page = all_items[start : start + limit]
        has_more = start + len(active_page) < len(all_items)
        next_after = str(active_page[-1].get("id")) if has_more and active_page else None
        items = [
            self._webhook_operator_document(
                value,
                principal=principal,
                active=active,
            )
            for value in active_page
            if isinstance(value, dict)
        ]
        if not manage:
            create_reason = permission_unavailable_reason(
                False,
                ApiPermission.MANAGE_CONFIGURATION,
                "the connected API principal cannot create Webhook Definitions",
            )
        elif not activate_permitted:
            create_reason = permission_unavailable_reason(
                False,
                ApiPermission.ACTIVATE_CONFIGURATION,
                "the connected API principal cannot publish configuration changes",
            )
        else:
            create_reason = None
        return json_response(
            start_response,
            200,
            {
                "activeConfiguration": active_configuration_document(active),
                "items": items,
                "total": len(all_items),
                "returned": len(items),
                "truncated": has_more,
                "hasMore": has_more,
                "nextAfter": next_after,
                "supportedEvents": list(webhook_events_supported()),
                "actions": {
                    "create": {
                        "available": create_reason is None,
                        "reason": create_reason,
                        "method": "POST",
                        "path": (
                            f"/api/configuration/revisions/{active.revision_id}/objects/webhooks"
                        ),
                        "sideEffects": "none",
                        "durableOutcome": (
                            "the Webhook definition is validated and published "
                            "as a new immutable Active configuration"
                        ),
                        "nextAction": "apply the definition; it becomes effective immediately",
                    },
                },
            },
        )

    def _webhook_detail(
        self, webhook_id: str, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        resolution = self._webhook_resolution(webhook_id, start_response)
        if not isinstance(resolution, tuple):
            return resolution
        active, raw = resolution
        return json_response(
            start_response,
            200,
            {
                "webhook": self._webhook_operator_document(
                    raw,
                    principal=principal,
                    active=active,
                ),
                "activeConfiguration": active_configuration_document(active),
                "supportedEvents": list(webhook_events_supported()),
            },
        )

    def _webhook_test(
        self,
        webhook_id: str,
        environ: dict,
        start_response: Callable,
        principal: ResolvedApiPrincipal,
    ) -> list[bytes]:
        """Run the explicit signed Webhook test bound to one exact revision.

        The browser submits only the advertised revision identity and
        optimistic version. The configuration digest is resolved server-side
        from the exact revision and handed to the existing signed-test
        service, so the browser neither receives nor submits a digest, and
        the resolved secret never leaves the process.
        """

        if self._webhook_tests is None or self._configuration_service is None:
            return error_response(
                start_response,
                503,
                "service_unavailable",
                "managed Webhook test service is unavailable",
            )
        require_empty_query(environ, "operations notification Webhook test")
        document = read_json_object(environ)
        form_mode = "webhook" in document
        if form_mode:
            if set(document) != {"webhook", "expectedRevisionId", "expectedVersion"}:
                raise ValueError(
                    "Webhook form test requires the current form, expectedRevisionId and "
                    "expectedVersion"
                )
            webhook = document["webhook"]
            if not isinstance(webhook, dict):
                raise ValueError("Webhook test form must be an object")
        elif set(document) != {"expectedRevisionId", "expectedVersion"}:
            raise ValueError(
                "Webhook test requires the current form or expectedRevisionId and expectedVersion"
            )
        expected_revision_id = document["expectedRevisionId"]
        if not isinstance(expected_revision_id, str) or not expected_revision_id.strip():
            raise ValueError("Webhook test expectedRevisionId must be a non-empty string")
        expected = document["expectedVersion"]
        if isinstance(expected, bool) or not isinstance(expected, int):
            raise ValueError("Webhook test expectedVersion must be an integer")
        revision = self._configuration_service.require(expected_revision_id)
        if revision.version != expected:
            return self._webhook_test_stale_response(
                start_response,
                revision_id=revision.revision_id,
                current_version=revision.version,
            )
        if form_mode:
            # A create form names a definition that does not exist yet, so the
            # form test binds only to the exact currently advertised Active
            # baseline that the editor is editing against.
            active = self._configuration_service.active()
            if (
                active is None
                or active.revision_id != expected_revision_id
                or active.version != expected
            ):
                return self._webhook_test_stale_response(
                    start_response,
                    revision_id=active.revision_id if active is not None else None,
                    current_version=active.version if active is not None else None,
                )
            result = self._webhook_tests.test_definition(
                webhook,
                webhook_id=webhook_id,
                actor=principal.principal_id,
                baseline=active,
            )
            result["revision"] = {
                "revisionId": active.revision_id,
                "version": active.version,
                "status": active.status.value,
            }
            return json_response(start_response, 200, result)
        # A valid historical revision with a matching version is still not the
        # displayed revision: only the exact currently advertised Active
        # revision that contains this definition may be tested, and the
        # rejection happens before any transport invocation.
        resolution = self._webhook_resolution(webhook_id, start_response)
        if not isinstance(resolution, tuple):
            return resolution
        active, _raw = resolution
        advertised = set()
        if active is not None:
            advertised.add(active.revision_id)
        if expected_revision_id not in advertised:
            return self._webhook_test_stale_response(
                start_response,
                revision_id=active.revision_id if active is not None else None,
                current_version=active.version if active is not None else None,
            )
        result = self._webhook_tests.test(
            expected_revision_id,
            webhook_id,
            expected_version=expected,
            expected_digest=revision.digest,
            actor=principal.principal_id,
        )
        # The digest is server-side binding evidence for the existing managed
        # surfaces; the bounded operator outcome never carries it.
        revision_evidence = dict(result.get("revision") or {})
        revision_evidence.pop("digest", None)
        result["revision"] = revision_evidence
        return json_response(start_response, 200, result)

    @staticmethod
    def _webhook_test_stale_response(
        start_response: Callable,
        *,
        revision_id: str | None,
        current_version: int | None,
    ):
        return error_response(
            start_response,
            409,
            "configuration_version_conflict",
            "the selected Webhook revision is stale; reload before testing",
            details={
                "revisionId": revision_id,
                "currentVersion": current_version,
                "durableState": "no test request was sent",
                "sideEffects": "none",
                "retrySafe": True,
                "nextAction": (
                    "reload the Webhook definition, then test the exact current revision again"
                ),
            },
        )

    def _delivery_operator_detail(
        self, delivery_id: str, start_response: Callable, principal: ResolvedApiPrincipal
    ) -> list[bytes]:
        """Bounded delivery detail with permission-aware recovery actions.

        The durable document comes from the shared NotificationDeliveryService
        authority; this projection only adds backend-authoritative action
        metadata so the Web journey can hide recovery controls with a truthful
        reason when the connected principal lacks the recovery permission.
        """

        detail = self._notification_deliveries.detail(
            delivery_id,
            lease_seconds=self._delivery_lease_seconds(),
        )
        manage = ApiPermission.MANAGE_CONFIGURATION in principal.permissions
        available = set(detail.get("recovery", {}).get("availableActions") or [])
        actions: dict[str, object] = {}
        if "requeue-dead-letter" in available:
            actions["requeue"] = {
                "available": manage,
                "reason": (
                    None
                    if manage
                    else permission_unavailable_reason(
                        manage,
                        ApiPermission.MANAGE_CONFIGURATION,
                        "the connected API principal cannot recover notification deliveries",
                    )
                ),
                "method": "POST",
                "path": f"/api/notifications/{delivery_id}/requeue",
                "requiresConfirmation": True,
                "sideEffects": "delivery_queue_state_only",
                "durableOutcome": (
                    "the dead-letter delivery returns to pending with the same identity; "
                    "attempts are reset"
                ),
                "nextAction": (
                    "confirm the requeue, then refresh this delivery to watch the worker reclaim it"
                ),
            }
        if "resolve-stale" in available:
            actions["resolveStale"] = {
                "available": manage,
                "reason": (
                    None
                    if manage
                    else permission_unavailable_reason(
                        manage,
                        ApiPermission.MANAGE_CONFIGURATION,
                        "the connected API principal cannot recover notification deliveries",
                    )
                ),
                "method": "POST",
                "path": f"/api/notifications/{delivery_id}/resolve-stale",
                "requiresConfirmation": True,
                "sideEffects": "delivery_queue_state_only",
                "durableOutcome": (
                    "the expired-lease delivery returns to pending with the same identity "
                    "and attempts"
                ),
                "nextAction": (
                    "confirm the stale resolution, then refresh this delivery to watch the "
                    "worker reclaim it"
                ),
            }
        detail["actions"] = actions
        return json_response(start_response, 200, detail)

    @staticmethod
    def _delivery_query(
        environ: dict,
    ) -> tuple[int, NotificationDeliveryStatus | None, DecodedCursor | None]:
        values = parse_qs(str(environ.get("QUERY_STRING", "")), keep_blank_values=True)
        if set(values).difference({"limit", "status", "cursor"}) or any(
            len(value) != 1 for value in values.values()
        ):
            raise ValueError("notification query accepts limit, status, and cursor once")
        limit = parse_bounded_limit(values.get("limit", ["100"])[0], "notification")
        raw_status = values.get("status")
        if raw_status is None or raw_status[0] == "all":
            status = None
        else:
            try:
                status = NotificationDeliveryStatus(raw_status[0])
            except ValueError as error:
                raise ValueError("notification status is invalid") from error
        raw_cursor = values.get("cursor")
        cursor = (
            decode_directional_cursor(
                raw_cursor[0],
                "notification_deliveries",
                expected_scope=status.value if status else "all",
            )
            if raw_cursor
            else None
        )
        return limit, status, cursor
