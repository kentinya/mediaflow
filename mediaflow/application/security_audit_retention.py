"""Apply the deployment's security audit retention independently of Active."""

from datetime import UTC, datetime, timedelta

from mediaflow.domain.security import SecurityAuditRepository

_RETENTION = timedelta(days=90)
_BATCH_SIZE = 500


def prune_expired_security_audit(repository: SecurityAuditRepository) -> None:
    repository.prune_security_audit(before=datetime.now(UTC) - _RETENTION, limit=_BATCH_SIZE)
