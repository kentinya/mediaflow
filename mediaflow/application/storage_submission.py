"""Original Storage publication evidence and current-target readback."""

from dataclasses import dataclass, field

from mediaflow.application.configuration_submission import ConfigurationSubmission
from mediaflow.application.configuration_values import canonical_objects


@dataclass(frozen=True)
class StorageSubmission(ConfigurationSubmission):
    scope: str = field(default="storage-form", init=False)

    @property
    def context_key(self) -> str:
        return "storageSubmissionId"

    @property
    def refusal_action(self) -> str:
        return "storage_form_not_committed"

    def committed(self, managed, audit, change):
        receipt = {
            "state": "COMMITTED",
            "revisionId": audit.object_id,
            "revisionSequence": audit.safe_after().get("revisionSequence"),
        }
        # The audit proves publication independently of either read below.
        # Neither an unavailable Active nor an unavailable history read reverses it.
        try:
            active = managed.active()
            if active is None:
                return receipt
            managed.verify_integrity(active)
            if active.revision_id == audit.object_id:
                return receipt
            managed.load_published_runtime(active.document)
            published = managed.repository.get_revision(audit.object_id)
            if published is None:
                return receipt
            managed.verify_integrity(published)
            storage_id = change["storageId"]
            original = next(
                (
                    item
                    for item in canonical_objects(published.document, "storages")
                    if item["id"] == storage_id
                ),
                None,
            )
            current = next(
                (
                    item
                    for item in canonical_objects(active.document, "storages")
                    if item["id"] == storage_id
                ),
                None,
            )
            if current != original:
                receipt["currentChanged"] = True
        except Exception:
            # The optional comparison has no bearing on the durable receipt.
            pass
        return receipt
