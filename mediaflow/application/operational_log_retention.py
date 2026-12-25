"""Apply operational-log retention from the current managed configuration."""

from datetime import UTC, datetime, timedelta

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.logging import OperationalLogRepository


def prune_active_operational_logs(
    configuration: ManagedConfigurationService, repository: OperationalLogRepository
) -> None:
    active = configuration.active()
    if active is None:
        return
    configuration.verify_integrity(active)
    runtime = configuration.load_published_runtime(active.document)
    # The enabled switch controls new writes, not retention of existing rows.
    repository.prune_operational_logs(
        before=datetime.now(UTC) - timedelta(days=runtime.operational_logging_retention_days),
        maximum_records=runtime.operational_logging_maximum_records,
        expected_active=(active.revision_id, active.digest),
    )
