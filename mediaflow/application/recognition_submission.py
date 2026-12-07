"""Exact Rules command outcomes in the configuration audit ledger."""

from dataclasses import dataclass

from mediaflow.application.configuration_submission import ConfigurationSubmission


@dataclass(frozen=True)
class RecognitionSubmission(ConfigurationSubmission):
    scope: str = "recognition"

    @property
    def context_key(self) -> str:
        return "recognitionSubmissionId" if self.scope == "recognition" else "policySubmissionId"

    @property
    def refusal_action(self) -> str:
        return (
            "recognition_not_committed"
            if self.scope == "recognition"
            else "rules_policy_not_committed"
        )
