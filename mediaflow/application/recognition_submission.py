"""Exact Rules command outcomes in the existing configuration audit ledger."""

from dataclasses import dataclass
from uuid import NAMESPACE_URL, UUID, uuid5

from mediaflow.application.configuration_snapshot import ManagedConfigurationService
from mediaflow.domain.configuration_integrity import canonical_document_digest
from mediaflow.domain.configuration_management import (
    ConfigurationChangeAudit,
    ConfigurationObjectKind,
)

_REFUSAL = "recognition_not_committed"


@dataclass(frozen=True)
class RecognitionSubmission:
    actor: str
    submission_id: str

    def __post_init__(self) -> None:
        if not isinstance(self.submission_id, str) or len(self.submission_id) != 36:
            raise ValueError("submissionId must be a canonical UUID")
        if str(UUID(self.submission_id)) != self.submission_id:
            raise ValueError("submissionId must be a canonical UUID")

    @property
    def audit_id(self) -> str:
        return str(uuid5(NAMESPACE_URL, f"mediaflow:recognition:{self.actor}:{self.submission_id}"))

    def context(self, command: dict) -> dict:
        return {
            "recognitionSubmissionId": self.submission_id,
            "requestDigest": canonical_document_digest(command),
        }

    def read(self, managed: ManagedConfigurationService, *, request_digest: str | None = None):
        audit = managed.repository.get_configuration_audit(self.audit_id)
        if audit is None or audit.actor != self.actor or audit.action not in {"activate", _REFUSAL}:
            return {"state": "UNRESOLVED"}
        change = audit.safe_after().get("objectChange", {})
        if change.get("recognitionSubmissionId") != self.submission_id:
            return {"state": "UNRESOLVED"}
        if request_digest is not None and change.get("requestDigest") != request_digest:
            return {"state": "MISMATCH"}
        if audit.action == _REFUSAL:
            return {"state": "NOT_COMMITTED", "failure": change["failure"]}
        return {"state": "COMMITTED", "revisionId": audit.object_id}

    def refuse(self, managed: ManagedConfigurationService, context: dict, failure: dict):
        # The success and refusal rows share the unique audit ID. Whichever
        # transaction commits first is the only terminal decision.
        try:
            managed.repository.record_configuration_audit(
                ConfigurationChangeAudit(
                    self.audit_id,
                    ConfigurationObjectKind.SYSTEM_SETTINGS,
                    self.submission_id,
                    _REFUSAL,
                    {},
                    {"objectChange": {**context, "failure": failure}},
                    managed._clock(),
                    self.actor,
                )
            )
        except Exception:
            # Another command may have committed the identical request while
            # this one was checking its baseline. Read the winning evidence.
            pass
        return self.read(managed, request_digest=context["requestDigest"])
