"""Production WSGI serving adapter.

MediaFlow's operator Web/API is a WSGI application.  The development listener
uses the Python standard library for trusted-loopback work; production Compose
uses this adapter and the declared Waitress dependency instead.
"""

from __future__ import annotations

import ipaddress
import os

_TRUSTED_PROXY_SETTING = "MEDIAFLOW_API_TRUSTED_PROXY"


def _trusted_proxy_address() -> str | None:
    value = os.environ.get(_TRUSTED_PROXY_SETTING, "").strip()
    if not value:
        return None
    try:
        if "%" in value:
            raise ValueError
        return str(ipaddress.ip_address(value))
    except ValueError:
        raise ValueError(f"{_TRUSTED_PROXY_SETTING} must be one literal IP address") from None


def serve(
    app,
    *,
    host: str,
    port: int,
    threads: int = 4,
) -> None:
    """Serve ``app`` with Waitress until the process is stopped."""

    if isinstance(threads, bool) or not isinstance(threads, int) or threads < 1:
        raise ValueError("production WSGI threads must be a positive integer")
    if not 1 <= port <= 65535:
        raise ValueError("production WSGI port must be between 1 and 65535")
    from waitress import serve as waitress_serve

    trusted_proxy = _trusted_proxy_address()
    if trusted_proxy is None:
        # Preserve scheme-only deployments; an unconfigured peer cannot
        # change REMOTE_ADDR.
        proxy_settings = {"clear_untrusted_proxy_headers": False}
    else:
        proxy_settings = {
            "trusted_proxy": trusted_proxy,
            "trusted_proxy_count": 1,
            "trusted_proxy_headers": {"x-forwarded-for", "x-forwarded-proto"},
            "clear_untrusted_proxy_headers": True,
        }
    waitress_serve(
        app,
        host=host,
        port=port,
        threads=threads,
        ident="MediaFlow",
        channel_timeout=120,
        **proxy_settings,
    )
