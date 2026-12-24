"""Wire the API's terminal Task events, Webhook tests and delivery recovery."""

from __future__ import annotations

import os

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.application.notification import NotificationPublisher, task_terminal_observer
from mediaflow.application.notification_delivery import NotificationDeliveryService
from mediaflow.application.webhook_test import WebhookTestService
from mediaflow.domain.notification import NotificationRepository, WebhookDefinition
from mediaflow.infrastructure.webhook import UrllibWebhookTransport


def _active_webhooks(
    configuration_service: ManagedConfigurationService | None,
) -> tuple[WebhookDefinition, ...]:
    if configuration_service is None:
        return ()
    active = configuration_service.active()
    if active is None:
        return ()
    configuration_service.verify_integrity(active)
    return tuple(configuration_service.load_published_runtime(active.document).webhooks)


def attach_api_task_terminal_notifications(
    repository, configuration_service: ManagedConfigurationService | None
) -> None:
    """Publish from the same post-commit Task boundary used by the Worker."""

    if configuration_service is None:
        return
    try:
        attach = getattr(repository, "add_task_terminal_observer", None)
    except Exception:
        # Focused read-only repositories can reject access to write capabilities.
        return
    if not callable(attach):
        return

    def terminal_targets() -> tuple[WebhookDefinition, ...]:
        try:
            return _active_webhooks(configuration_service)
        except Exception:
            return ()

    attach(task_terminal_observer(NotificationPublisher(repository, terminal_targets)))


class ApiNotifications:
    def __init__(
        self,
        repository: NotificationRepository,
        configuration_service: ManagedConfigurationService | None,
        *,
        webhook_transport: object | None,
    ) -> None:
        self.webhook_tests = (
            WebhookTestService(
                configuration_service,
                webhook_transport if webhook_transport is not None else UrllibWebhookTransport(),
                audit_repository=repository,
            )
            if configuration_service is not None
            else None
        )

        def recovery_targets() -> dict[str, WebhookDefinition]:
            return {
                item.webhook_id: item
                for item in _active_webhooks(configuration_service)
                if item.enabled and os.environ.get(item.secret_env)
            }

        self.deliveries = NotificationDeliveryService(
            repository,
            audit_repository=repository,
            target_resolver=recovery_targets if configuration_service else None,
        )
