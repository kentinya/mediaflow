"""Current Bearer authority read on the connection committing the work."""

import json
import sqlite3
from datetime import UTC, datetime

from mediaflow.domain.api_tokens import ApiTokenAdmissionError
from mediaflow.domain.security import ROLE_PERMISSIONS, ApiPermission, ApiRole


def require_live_api_token(
    connection: sqlite3.Connection,
    token_id: str,
    *permissions: ApiPermission,
    account_id: str | None = None,
    known_actor: bool = False,
) -> None:
    """Serialize the authorization decision with revocation and the admission write."""
    row = connection.execute(
        """
        SELECT token.account_id, token.permissions_json, token.expires_at, token.revoked_at,
               account.enabled, account.roles_json
        FROM api_tokens token
        JOIN accounts account ON account.account_id = token.account_id
        WHERE token.token_id = ?
        """,
        (token_id,),
    ).fetchone()
    if row is None and known_actor:
        # Some shared admissions carry an actor ID, not a credential type.
        # Token rows are retained even after expiry or revocation.
        return
    if (
        row is None
        or row["revoked_at"] is not None
        or datetime.now(UTC) >= datetime.fromisoformat(row["expires_at"])
        or not row["enabled"]
        or (account_id is not None and row["account_id"] != account_id)
    ):
        raise ApiTokenAdmissionError()
    granted = json.loads(row["permissions_json"])
    for permission in permissions:
        if permission.value not in granted:
            raise ApiTokenAdmissionError(permission)
    if account_id is not None and ApiPermission.GRANT_UNATTENDED_EXECUTION in permissions:
        roles = json.loads(row["roles_json"])
        if not any(
            ApiPermission.GRANT_UNATTENDED_EXECUTION in ROLE_PERMISSIONS[ApiRole(role)]
            for role in roles
        ):
            raise ApiTokenAdmissionError(ApiPermission.GRANT_UNATTENDED_EXECUTION)
