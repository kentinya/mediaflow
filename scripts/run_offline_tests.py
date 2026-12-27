"""Run unittest discovery with external DNS and IP connections disabled."""

from __future__ import annotations

import ipaddress
import socket
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch


def _loopback(host: str | bytes | None) -> bool:
    if host is None or host in ("", b""):
        return True
    if isinstance(host, bytes):
        host = host.decode("ascii")
    if host.lower().rstrip(".") == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback


def main() -> int:
    blocked = []
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))

    def check(host: str | bytes | None) -> None:
        if not _loopback(host):
            blocked.append(None)
            raise OSError("offline tests only allow loopback network destinations")

    getaddrinfo = socket.getaddrinfo
    gethostbyname = socket.gethostbyname
    gethostbyname_ex = socket.gethostbyname_ex
    gethostbyaddr = socket.gethostbyaddr

    def checked_lookup(lookup):
        def call(host, *args, **kwargs):
            check(host)
            return lookup(host, *args, **kwargs)

        return call

    def checked_socket_call(method):
        def call(sock, *args):
            if sock.family in (socket.AF_INET, socket.AF_INET6):
                check(args[-1][0])
            return method(sock, *args)

        return call

    with ExitStack() as stack:
        for lookup in (getaddrinfo, gethostbyname, gethostbyname_ex, gethostbyaddr):
            stack.enter_context(patch.object(socket, lookup.__name__, checked_lookup(lookup)))
        for method in (socket.socket.connect, socket.socket.connect_ex, socket.socket.sendto):
            stack.enter_context(
                patch.object(socket.socket, method.__name__, checked_socket_call(method))
            )
        suite = unittest.defaultTestLoader.discover(str(root / "tests"))
        result = unittest.TextTestRunner().run(suite)

    if blocked:
        print(f"Offline suite blocked {len(blocked)} external network attempt(s).", file=sys.stderr)
    return 0 if result.wasSuccessful() and not blocked else 1


if __name__ == "__main__":
    raise SystemExit(main())
