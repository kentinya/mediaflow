"""Bounded HTTP failure documents shared by discovery entry points."""

from __future__ import annotations

from collections.abc import Callable

from mediaflow.interfaces.api_http import error_response


def discovery_unavailable(start_response: Callable) -> list[bytes]:
    return error_response(
        start_response,
        503,
        "service_unavailable",
        "bounded folder discovery is unavailable",
        details={
            "durableState": "no_discovery_created",
            "sideEffects": "none",
            "retrySafe": True,
            "nextAction": (
                "restore the discovery service and Processing Worker, then reload the "
                "Operations task center"
            ),
        },
    )


def discovery_step_error(start_response: Callable, error) -> list[bytes]:
    """One bounded, secret-free failure for a discovery step."""

    return error_response(
        start_response,
        int(getattr(error, "status", 409) or 409),
        str(getattr(error, "code", "discovery_rejected") or "discovery_rejected"),
        str(error),
        details={
            "nextAction": getattr(error, "next_action", None),
            "durableState": (
                "rejected_without_mutation"
                if int(getattr(error, "status", 409) or 409) < 500
                else "rejection_unconfirmed"
            ),
            "sideEffects": "none",
            "retrySafe": int(getattr(error, "status", 409) or 409) < 500,
            **{
                key: value
                for key, value in dict(getattr(error, "details", {}) or {}).items()
                if key not in {"nextAction", "sideEffects", "retrySafe", "durableState"}
            },
        },
    )
