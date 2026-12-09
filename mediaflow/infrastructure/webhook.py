from __future__ import annotations

import urllib.error
import urllib.request

from mediaflow.application.notification import WebhookTransportError
from mediaflow.domain.notification import WebhookRequest


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class UrllibWebhookTransport:
    """HTTPS webhook adapter that deliberately refuses redirects."""

    def __init__(self) -> None:
        self._opener = urllib.request.build_opener(_NoRedirect)

    def send(self, request: WebhookRequest) -> int:
        value = urllib.request.Request(
            request.url,
            data=request.body,
            headers=request.headers,
            method="POST",
        )
        try:
            with self._opener.open(value, timeout=request.timeout_seconds) as response:
                return int(response.status)
        except urllib.error.HTTPError as error:
            return int(error.code)
        except TimeoutError as error:
            # A wait for the receiver that ran out is its own outcome: the
            # request may have arrived, so callers keep the test timeout
            # category instead of a generic transport failure.
            raise TimeoutError("webhook transport timed out") from error
        except urllib.error.URLError as error:
            if isinstance(error.reason, TimeoutError):
                raise TimeoutError("webhook transport timed out") from error
            raise WebhookTransportError("webhook transport failed") from error
        except OSError as error:
            raise WebhookTransportError("webhook transport failed") from error
