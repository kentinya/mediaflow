"""Web accounts, sessions, scoped tokens and security audit persistence."""

from __future__ import annotations

import json
import sqlite3
from _thread import RLock
from dataclasses import replace
from datetime import UTC, datetime

from mediaflow.domain.accounts import (
    Account,
    AccountAuditRecord,
    AccountAuthenticationError,
    AccountPurpose,
    AccountSessionRecord,
    AuthenticatedAccount,
    OneTimeCodeRecord,
    session_idle_limit,
)
from mediaflow.domain.api_tokens import (
    ApiTokenRecord,
    ApiTokenScope,
    AuthenticatedApiToken,
)
from mediaflow.domain.security import ApiPermission, ApiRole, SecurityAuditRecord
from mediaflow.infrastructure.sqlite_runtime_schema import (
    SCHEMA_VERSION as SCHEMA_VERSION,
)


class SQLiteIdentityRepository:
    """Web accounts, sessions, scoped tokens and security audit persistence."""

    def __init__(self, connection: sqlite3.Connection, lock: RLock) -> None:
        self._connection = connection
        self._lock = lock

    def count_accounts(self) -> int:
        with self._lock:
            row = self._connection.execute("SELECT COUNT(*) AS total FROM accounts").fetchone()
        return int(row["total"])

    def get_account(self, account_id: str) -> Account | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM accounts WHERE account_id = ?", (account_id,)
            ).fetchone()
        return self._account(row) if row is not None else None

    def get_account_by_username(self, username: str) -> Account | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM accounts WHERE username_key = ?", (username.casefold(),)
            ).fetchone()
        return self._account(row) if row is not None else None

    def account_password_hash(self, account_id: str) -> str | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT password_hash FROM accounts WHERE account_id = ?", (account_id,)
            ).fetchone()
        return None if row is None else str(row["password_hash"])

    def create_account(self, account: Account, password_hash: str) -> None:
        """Create one non-bootstrap account row for fixtures and future management."""

        with self._lock, self._connection:
            self._insert_account_locked(account, password_hash)

    def list_accounts(self) -> tuple[Account, ...]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM accounts ORDER BY username_key, account_id"
            ).fetchall()
        return tuple(self._account(row) for row in rows)

    def reserve_authentication_attempt(
        self,
        scope: str,
        account_id: str | None,
        source_address: str,
        *,
        now: datetime,
        expires_at: datetime,
        attempt_limit: int,
        bucket_limit: int,
    ) -> int | None:
        """Check and reserve capacity before hashing, without holding the write lock during it."""

        key = (scope, account_id or "", source_address)
        with self._lock, self._connection:
            self._connection.execute("BEGIN IMMEDIATE")
            self._connection.execute(
                "DELETE FROM account_auth_attempts WHERE expires_at < ?", (now.timestamp(),)
            )
            attempts = self._connection.execute(
                "SELECT COUNT(*) FROM account_auth_attempts "
                "WHERE scope = ? AND account_id = ? AND source_address = ?",
                key,
            ).fetchone()[0]
            if attempts >= attempt_limit:
                return None
            if not attempts:
                buckets = self._connection.execute(
                    """
                    SELECT COUNT(*) FROM (
                        SELECT 1 FROM account_auth_attempts WHERE scope = ?
                        GROUP BY account_id, source_address
                    )
                    """,
                    (scope,),
                ).fetchone()[0]
                if buckets >= bucket_limit:
                    return None
            return self._connection.execute(
                """
                INSERT INTO account_auth_attempts(scope, account_id, source_address, expires_at)
                VALUES (?, ?, ?, ?)
                """,
                (*key, expires_at.timestamp()),
            ).lastrowid

    def finish_authentication_attempt(
        self, attempt_id: int, *, failed_until: datetime | None = None
    ) -> None:
        """Charge a failed verification, or release a reservation without clearing failures."""

        with self._lock, self._connection:
            if failed_until is None:
                self._connection.execute(
                    "DELETE FROM account_auth_attempts WHERE attempt_id = ? AND failed = 0",
                    (attempt_id,),
                )
            else:
                self._connection.execute(
                    "UPDATE account_auth_attempts SET failed = 1, expires_at = ? "
                    "WHERE attempt_id = ? AND failed = 0",
                    (failed_until.timestamp(), attempt_id),
                )

    def _clear_authentication_failures_locked(self, attempt_id: int) -> None:
        key = self._connection.execute(
            "SELECT scope, account_id, source_address FROM account_auth_attempts "
            "WHERE attempt_id = ? AND failed = 0",
            (attempt_id,),
        ).fetchone()
        if key is not None:
            # A success does not release other requests still verifying a credential.
            self._connection.execute(
                "DELETE FROM account_auth_attempts "
                "WHERE scope = ? AND account_id = ? AND source_address = ? "
                "AND (failed = 1 OR attempt_id = ?)",
                (*key, attempt_id),
            )

    def create_api_token(
        self,
        value: ApiTokenRecord,
        audit: AccountAuditRecord | None = None,
    ) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                """
                INSERT INTO api_tokens (
                    token_id, account_id, name, scope, permissions_json,
                    token_hash, created_at, expires_at, revoked_at, last_used_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    value.token_id,
                    value.account_id,
                    value.name,
                    value.scope.value,
                    json.dumps(sorted(permission.value for permission in value.permissions)),
                    value.token_hash,
                    value.created_at.isoformat(),
                    value.expires_at.isoformat(),
                    value.revoked_at.isoformat() if value.revoked_at else None,
                    value.last_used_at.isoformat() if value.last_used_at else None,
                ),
            )
            if audit is not None:
                self._insert_account_audit_locked(audit)

    def list_api_tokens(self, account_id: str) -> tuple[ApiTokenRecord, ...]:
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT * FROM api_tokens WHERE account_id = ?
                ORDER BY created_at DESC, token_id DESC
                """,
                (account_id,),
            ).fetchall()
        return tuple(self._api_token(row) for row in rows)

    def get_api_token(self, token_id: str) -> ApiTokenRecord | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM api_tokens WHERE token_id = ?", (token_id,)
            ).fetchone()
        return self._api_token(row) if row is not None else None

    def revoke_api_token(
        self,
        token_id: str,
        *,
        revoked_at: datetime,
        audit: AccountAuditRecord,
    ) -> ApiTokenRecord | None:
        """Revoke one token once; a repeated command keeps the original instant."""

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    "SELECT * FROM api_tokens WHERE token_id = ?", (token_id,)
                ).fetchone()
                if row is None:
                    self._connection.commit()
                    return None
                record = self._api_token(row)
                if record.revoked_at is not None:
                    self._connection.commit()
                    return record
                self._connection.execute(
                    """
                    UPDATE api_tokens SET revoked_at = ?
                    WHERE token_id = ? AND revoked_at IS NULL
                    """,
                    (revoked_at.isoformat(), token_id),
                )
                self._insert_account_audit_locked(audit)
                self._connection.commit()
                return replace(record, revoked_at=revoked_at)
            except BaseException:
                self._connection.rollback()
                raise

    def authenticate_api_token(
        self,
        token_hash: str,
        *,
        now: datetime,
    ) -> AuthenticatedApiToken | None:
        """Resolve one live token and its enabled issuing account.

        Expired and revoked rows stay readable in the token list; they simply
        cannot authenticate.  Successful use records the last-used instant on
        the token's own row, never on any Task, Result or configuration row.
        """

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    """
                    SELECT token.*, account.enabled AS account_enabled
                    FROM api_tokens token
                    JOIN accounts account ON account.account_id = token.account_id
                    WHERE token.token_hash = ?
                    """,
                    (token_hash,),
                ).fetchone()
                if row is None:
                    self._connection.commit()
                    return None
                record = self._api_token(row)
                if (
                    record.revoked_at is not None
                    or now >= record.expires_at
                    or not bool(row["account_enabled"])
                ):
                    self._connection.commit()
                    return None
                self._connection.execute(
                    "UPDATE api_tokens SET last_used_at = ? WHERE token_id = ?",
                    (now.isoformat(), record.token_id),
                )
                self._connection.commit()
                return AuthenticatedApiToken(
                    record.token_id,
                    record.account_id,
                    record.name,
                    record.scope,
                    record.permissions,
                    record.expires_at,
                )
            except BaseException:
                self._connection.rollback()
                raise

    @staticmethod
    def _api_token(row: sqlite3.Row) -> ApiTokenRecord:
        scope = ApiTokenScope(row["scope"])
        permissions = frozenset(
            ApiPermission(value) for value in json.loads(row["permissions_json"])
        )
        return ApiTokenRecord(
            row["token_id"],
            row["account_id"],
            row["name"],
            scope,
            permissions,
            row["token_hash"],
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["expires_at"]),
            datetime.fromisoformat(row["revoked_at"]) if row["revoked_at"] else None,
            datetime.fromisoformat(row["last_used_at"]) if row["last_used_at"] else None,
        )

    def create_one_time_code(
        self,
        value: OneTimeCodeRecord,
        audit: AccountAuditRecord | None = None,
    ) -> None:
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                self._connection.execute(
                    """
                    INSERT INTO account_one_time_codes (
                        code_id, account_id, purpose, code_hash, created_at,
                        expires_at, used_at, issued_by
                    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
                    """,
                    (
                        value.code_id,
                        value.account_id,
                        value.purpose.value,
                        value.code_hash,
                        value.created_at.isoformat(),
                        value.expires_at.isoformat(),
                        value.issued_by,
                    ),
                )
                if audit is not None:
                    self._insert_account_audit_locked(audit)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise

    def consume_first_admin_code(
        self,
        *,
        code_hash: str,
        account: Account,
        password_hash: str,
        session: AccountSessionRecord,
        audit: AccountAuditRecord,
        now: datetime,
        attempt_id: int,
    ) -> Account:
        """Atomically consume one setup code and create the only first admin."""

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                code = self._require_code_locked(code_hash, AccountPurpose.FIRST_ADMIN, now=now)
                total = self._connection.execute(
                    "SELECT COUNT(*) AS total FROM accounts"
                ).fetchone()
                if int(total["total"]) != 0:
                    raise AccountAuthenticationError(
                        "setup_completed",
                        "A first administrator already exists.",
                        status=409,
                        next_action="sign in with the existing account",
                        durable_state="the one-time code was not consumed",
                        retry_safe=False,
                    )
                if code["account_id"] is not None:
                    raise AccountAuthenticationError(
                        "setup_code_invalid",
                        "The one-time code is not valid for first-administrator setup.",
                        status=401,
                        next_action="generate a new setup code on the MediaFlow host",
                        durable_state="no account was created",
                    )
                self._insert_account_locked(account, password_hash)
                self._mark_code_used_locked(code["code_id"], now)
                self._insert_session_locked(session)
                self._insert_account_audit_locked(
                    replace(
                        audit,
                        account_id=account.account_id,
                        detail=None,
                    )
                )
                self._clear_authentication_failures_locked(attempt_id)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
        return account

    def consume_reset_code(
        self,
        *,
        code_hash: str,
        password_hash: str,
        now: datetime,
        audit: AccountAuditRecord,
        attempt_id: int,
    ) -> Account:
        """Atomically reset one bound account's password and revoke its Web sessions."""

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                code = self._require_code_locked(code_hash, AccountPurpose.RESET_PASSWORD, now=now)
                account_id = code["account_id"]
                if not isinstance(account_id, str):
                    raise AccountAuthenticationError(
                        "reset_code_invalid",
                        "The one-time code is not bound to an account.",
                        status=401,
                        next_action="generate a new reset code for the target account",
                        durable_state="no password or session changed",
                    )
                row = self._connection.execute(
                    "SELECT * FROM accounts WHERE account_id = ?", (account_id,)
                ).fetchone()
                if row is None:
                    raise AccountAuthenticationError(
                        "reset_code_invalid",
                        "The account for this reset code no longer exists.",
                        status=401,
                        next_action="check the account list and issue a new reset code",
                        durable_state="no password or session changed",
                    )
                self._connection.execute(
                    """
                    UPDATE accounts
                    SET password_hash = ?, updated_at = ?, password_changed_at = ?
                    WHERE account_id = ?
                    """,
                    (
                        password_hash,
                        now.isoformat(),
                        now.isoformat(),
                        account_id,
                    ),
                )
                self._connection.execute(
                    """
                    UPDATE account_sessions
                    SET revoked_at = ?
                    WHERE account_id = ? AND revoked_at IS NULL
                    """,
                    (now.isoformat(), account_id),
                )
                self._mark_code_used_locked(code["code_id"], now)
                self._insert_account_audit_locked(replace(audit, account_id=account_id))
                self._clear_authentication_failures_locked(attempt_id)
                self._connection.commit()
                account = self._account(row)
            except BaseException:
                self._connection.rollback()
                raise
        return replace(account, password_changed_at=now, updated_at=now)

    def create_account_session(
        self,
        value: AccountSessionRecord,
        *,
        audit: AccountAuditRecord | None = None,
        attempt_id: int | None = None,
    ) -> None:
        with self._lock, self._connection:
            self._insert_session_locked(value)
            if audit is not None:
                self._insert_account_audit_locked(audit)
            if attempt_id is not None:
                self._clear_authentication_failures_locked(attempt_id)

    def authenticate_account_session(
        self,
        token_hash: str,
        *,
        now: datetime,
    ) -> AuthenticatedAccount | None:
        """Validate one session token digest and slide its idle boundary."""

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    """
                    SELECT s.*, a.username, a.roles_json, a.enabled,
                           a.created_at AS account_created_at,
                           a.updated_at AS account_updated_at,
                           a.password_changed_at AS account_password_changed_at
                    FROM account_sessions s
                    JOIN accounts a ON a.account_id = s.account_id
                    WHERE s.token_hash = ?
                    """,
                    (token_hash,),
                ).fetchone()
                if row is None or row["revoked_at"] is not None:
                    self._connection.commit()
                    return None
                absolute = datetime.fromisoformat(row["absolute_expires_at"])
                idle_limit = session_idle_limit(bool(row["persistent"]))
                # Older code could store an idle expiry later than the issued policy allows.
                idle_expires = datetime.fromisoformat(row["last_used_at"]) + idle_limit
                expires = min(absolute, datetime.fromisoformat(row["expires_at"]), idle_expires)
                if now >= expires:
                    self._connection.execute(
                        "UPDATE account_sessions SET revoked_at = ? WHERE session_id = ?",
                        (now.isoformat(), row["session_id"]),
                    )
                    self._connection.commit()
                    return None
                if not bool(row["enabled"]):
                    self._connection.execute(
                        """
                        UPDATE account_sessions SET revoked_at = ?
                        WHERE account_id = ? AND revoked_at IS NULL
                        """,
                        (now.isoformat(), row["account_id"]),
                    )
                    self._connection.commit()
                    return None
                next_expiry = min(now + idle_limit, absolute)
                self._connection.execute(
                    """
                    UPDATE account_sessions
                    SET last_used_at = ?, expires_at = ?
                    WHERE session_id = ?
                    """,
                    (now.isoformat(), next_expiry.isoformat(), row["session_id"]),
                )
                self._connection.commit()
                account = self._account_from_session_row(row)
                return AuthenticatedAccount(
                    account,
                    str(row["session_id"]),
                    next_expiry,
                    absolute,
                )
            except BaseException:
                self._connection.rollback()
                raise

    def revoke_account_session_by_hash(self, token_hash: str, *, now: datetime) -> str | None:
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                row = self._connection.execute(
                    """
                    SELECT account_id FROM account_sessions
                    WHERE token_hash = ? AND revoked_at IS NULL
                    """,
                    (token_hash,),
                ).fetchone()
                if row is None:
                    self._connection.commit()
                    return None
                self._connection.execute(
                    """
                    UPDATE account_sessions SET revoked_at = ?
                    WHERE token_hash = ? AND revoked_at IS NULL
                    """,
                    (now.isoformat(), token_hash),
                )
                self._connection.commit()
                return str(row["account_id"])
            except BaseException:
                self._connection.rollback()
                raise

    def revoke_account_sessions(self, account_id: str, *, now: datetime) -> int:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                """
                UPDATE account_sessions SET revoked_at = ?
                WHERE account_id = ? AND revoked_at IS NULL
                """,
                (now.isoformat(), account_id),
            )
            return int(cursor.rowcount)

    def change_account_password(
        self,
        *,
        account_id: str,
        password_hash: str,
        now: datetime,
        audit: AccountAuditRecord,
    ) -> None:
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                cursor = self._connection.execute(
                    """
                    UPDATE accounts
                    SET password_hash = ?, updated_at = ?, password_changed_at = ?
                    WHERE account_id = ?
                    """,
                    (password_hash, now.isoformat(), now.isoformat(), account_id),
                )
                if cursor.rowcount != 1:
                    raise AccountAuthenticationError(
                        "account_not_found",
                        "The account no longer exists.",
                        status=401,
                        next_action="sign in again",
                        durable_state="no password or session changed",
                    )
                self._connection.execute(
                    """
                    UPDATE account_sessions SET revoked_at = ?
                    WHERE account_id = ? AND revoked_at IS NULL
                    """,
                    (now.isoformat(), account_id),
                )
                self._insert_account_audit_locked(replace(audit, account_id=account_id))
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise

    def append_account_audit(self, value: AccountAuditRecord) -> None:
        with self._lock, self._connection:
            self._insert_account_audit_locked(value)

    def list_account_auth_audit(self, *, limit: int = 100) -> tuple[AccountAuditRecord, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError("account audit limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT * FROM account_auth_audit
                ORDER BY occurred_at DESC, audit_id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return tuple(
            AccountAuditRecord(
                row["audit_id"],
                datetime.fromisoformat(row["occurred_at"]),
                row["account_id"],
                row["action"],
                row["outcome"],
                row["source_address"],
                row["detail"],
            )
            for row in rows
        )

    def _require_code_locked(self, code_hash: str, purpose: AccountPurpose, *, now: datetime):
        row = self._connection.execute(
            "SELECT * FROM account_one_time_codes WHERE code_hash = ?", (code_hash,)
        ).fetchone()
        if row is None or row["used_at"] is not None or row["purpose"] != purpose.value:
            raise AccountAuthenticationError(
                "setup_code_invalid",
                "The one-time code is not valid.",
                status=401,
                next_action="generate a new code on the MediaFlow host and try again",
                durable_state="no account, password or session changed",
                field="code",
            )
        if now >= datetime.fromisoformat(row["expires_at"]):
            raise AccountAuthenticationError(
                "setup_code_expired",
                "The one-time code has expired.",
                status=401,
                next_action="generate a new code on the MediaFlow host and try again",
                durable_state="no account, password or session changed",
                field="code",
            )
        return row

    def _mark_code_used_locked(self, code_id: str, now: datetime) -> None:
        cursor = self._connection.execute(
            """
            UPDATE account_one_time_codes SET used_at = ?
            WHERE code_id = ? AND used_at IS NULL
            """,
            (now.isoformat(), code_id),
        )
        if cursor.rowcount != 1:
            raise AccountAuthenticationError(
                "setup_code_invalid",
                "The one-time code was already used.",
                status=401,
                next_action="generate a new code on the MediaFlow host and try again",
                durable_state="no second account or password change was committed",
            )

    def _insert_account_locked(self, account: Account, password_hash: str) -> None:
        self._connection.execute(
            """
            INSERT INTO accounts (
                account_id, username, username_key, password_hash, roles_json,
                enabled, created_at, updated_at, password_changed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                account.account_id,
                account.username,
                account.username.casefold(),
                password_hash,
                json.dumps([role.value for role in account.roles], sort_keys=True),
                1 if account.enabled else 0,
                account.created_at.isoformat(),
                account.updated_at.isoformat(),
                account.password_changed_at.isoformat(),
            ),
        )

    def _insert_session_locked(self, value: AccountSessionRecord) -> None:
        self._connection.execute(
            """
            INSERT INTO account_sessions (
                session_id, account_id, token_hash, created_at, last_used_at,
                expires_at, absolute_expires_at, revoked_at, persistent
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                value.session_id,
                value.account_id,
                value.token_hash,
                value.created_at.isoformat(),
                value.last_used_at.isoformat(),
                value.expires_at.isoformat(),
                value.absolute_expires_at.isoformat(),
                value.revoked_at.isoformat() if value.revoked_at else None,
                value.persistent,
            ),
        )

    def _insert_account_audit_locked(self, value: AccountAuditRecord) -> None:
        self._connection.execute(
            """
            INSERT INTO account_auth_audit (
                audit_id, occurred_at, account_id, action, outcome,
                source_address, detail
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                value.audit_id,
                value.occurred_at.isoformat(),
                value.account_id,
                value.action,
                value.outcome,
                value.source_address,
                value.detail,
            ),
        )

    @staticmethod
    def _account(row: sqlite3.Row) -> Account:
        return Account(
            row["account_id"],
            row["username"],
            tuple(ApiRole(value) for value in json.loads(row["roles_json"])),
            bool(row["enabled"]),
            datetime.fromisoformat(row["created_at"]),
            datetime.fromisoformat(row["updated_at"]),
            datetime.fromisoformat(row["password_changed_at"]),
        )

    @classmethod
    def _account_from_session_row(cls, row: sqlite3.Row) -> Account:
        return Account(
            row["account_id"],
            row["username"],
            tuple(ApiRole(value) for value in json.loads(row["roles_json"])),
            bool(row["enabled"]),
            datetime.fromisoformat(row["account_created_at"]),
            datetime.fromisoformat(row["account_updated_at"]),
            datetime.fromisoformat(row["account_password_changed_at"]),
        )

    def append_security_audit(self, value: SecurityAuditRecord) -> None:
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO security_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    value.audit_id,
                    value.occurred_at.isoformat(),
                    value.principal_id,
                    value.method,
                    value.route,
                    value.action,
                    value.outcome,
                    value.http_status,
                    value.request_id,
                    value.source_address,
                ),
            )

    def prune_security_audit(self, *, before: datetime, limit: int) -> int:
        if before.utcoffset() is None:
            raise ValueError("security audit cutoff must include a timezone")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError("security audit prune limit must be between 1 and 1000")
        cutoff = before.astimezone(UTC).isoformat()
        # Production audit writers store UTC ISO timestamps; do not compare
        # timestamps in any other timezone lexically against a UTC cutoff.
        with self._lock, self._connection:
            return self._connection.execute(
                """
                DELETE FROM security_audit WHERE audit_id IN (
                    SELECT audit_id FROM security_audit
                    WHERE occurred_at < ? AND occurred_at GLOB '*+00:00'
                    ORDER BY occurred_at, audit_id LIMIT ?
                )
                """,
                (cutoff, limit),
            ).rowcount

    def list_security_audit(self, *, limit: int = 100) -> tuple[SecurityAuditRecord, ...]:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 1000:
            raise ValueError("security audit limit must be between 1 and 1000")
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM security_audit ORDER BY occurred_at DESC, audit_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return tuple(
            SecurityAuditRecord(
                row["audit_id"],
                datetime.fromisoformat(row["occurred_at"]),
                row["principal_id"],
                row["method"],
                row["route"],
                row["action"],
                row["outcome"],
                row["http_status"],
                row["request_id"],
                row["source_address"],
            )
            for row in rows
        )
