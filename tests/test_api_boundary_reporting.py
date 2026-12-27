from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.interfaces.api_audit import ApiAudit
from mediaflow.interfaces.api_http import error_response, json_response
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.test_api_security import principals, request


class ApiBoundaryReportingTests(unittest.TestCase):
    def test_completed_wsgi_response_survives_a_failed_outcome_audit(self) -> None:
        with (
            tempfile.TemporaryDirectory() as temporary,
            SQLiteTaskRepository(Path(temporary, "runtime.sqlite3")) as repository,
        ):
            api = MediaFlowApi(repository, principals=principals())
            original = ApiAudit.record

            def fail_outcome(
                audit, environ, request_id, principal, method, path, action, outcome, status
            ):
                if outcome == "allowed":
                    raise RuntimeError("private diagnostic and credential")
                original(
                    audit, environ, request_id, principal, method, path, action, outcome, status
                )

            with (
                patch.object(ApiAudit, "record", fail_outcome),
                self.assertLogs("mediaflow.interfaces.api_audit", "ERROR") as logged,
            ):
                status, document = request(api, "GET", "/api/security-audit", token="admin-token")
            self.assertEqual(200, status, document)
            self.assertEqual(
                ["ERROR:mediaflow.interfaces.api_audit:Security audit write failed (HTTP 200)"],
                logged.output,
            )

    def test_unlisted_standard_and_custom_error_statuses_have_json_responses(self) -> None:
        for code, line in ((418, "418 I'm a Teapot"), (599, "599 Unknown Status")):
            with self.subTest(code=code):
                start_response = Mock()
                body = error_response(start_response, code, "test_error", "bounded failure")
                status, headers = start_response.call_args.args
                self.assertEqual(line, status)
                self.assertEqual("application/json; charset=utf-8", dict(headers)["Content-Type"])
                self.assertEqual("test_error", json.loads(b"".join(body))["error"]["code"])

    def test_401_challenge_is_still_optional(self) -> None:
        for challenge in (True, False):
            with self.subTest(challenge=challenge):
                start_response = Mock()
                json_response(start_response, 401, {}, challenge=challenge)
                self.assertEqual(
                    challenge,
                    "WWW-Authenticate" in dict(start_response.call_args.args[1]),
                )
