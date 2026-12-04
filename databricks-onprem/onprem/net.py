"""Network diagnostics: can this cluster reach the on-prem hosts at all?

Run these before anything else. A failed JDBC or SMB connection says little;
a DNS / TCP check says exactly which layer is missing.
"""

from __future__ import annotations

import socket
import time

# Greek hints, written for the people who will read the notebook output.
HINTS = {
    "ok": "OK: το cluster φτάνει στον host.",
    "dns": (
        "Το DNS του cluster δεν βρίσκει τον host. Βάλε custom DNS στο VNet του "
        "Databricks (τους domain controllers / DNS forwarder του on-prem) ή "
        "χρησιμοποίησε IP."
    ),
    "timeout": (
        "Timeout: δεν υπάρχει δρόμος ή κάποιο firewall κόβει. Έλεγξε: VNet "
        "injection του workspace, peering με το VNet του VM του Integration "
        "Runtime, NSG, ότι το on-prem έχει route πίσω προς τα subnets του "
        "Databricks, και το on-prem firewall."
    ),
    "refused": (
        "Ο host απαντά αλλά η πόρτα είναι κλειστή. Λάθος πόρτα; Named instance "
        "με δυναμική πόρτα; Firewall στον ίδιο τον server;"
    ),
    "unreachable": (
        "Network unreachable: το cluster δεν έχει route προς αυτό το δίκτυο "
        "(συνήθως λείπει VNet injection ή peering)."
    ),
    "error": "Άλλο σφάλμα δικτύου, δες τη στήλη error.",
}


def parse_targets(text: str, default_port: int = 1433) -> list[tuple[str, int]]:
    """Parse 'host:port, host2, 10.0.0.5:445' into [(host, port), ...].

    Separators: comma, semicolon, whitespace or newline. A target without a
    port gets ``default_port``.
    """
    targets: list[tuple[str, int]] = []
    for raw in text.replace(";", ",").replace("\n", ",").split(","):
        for item in raw.split():
            item = item.strip()
            if not item:
                continue
            host, sep, port = item.rpartition(":")
            if not sep:
                host, port = item, str(default_port)
            if not host:
                raise ValueError(f"Λείπει host στο '{item}'")
            if not port.isdigit() or not 0 < int(port) < 65536:
                raise ValueError(f"Μη έγκυρη πόρτα στο '{item}'")
            targets.append((host, int(port)))
    return targets


def _classify(exc: BaseException) -> str:
    if isinstance(exc, socket.gaierror):
        return "dns"
    if isinstance(exc, (socket.timeout, TimeoutError)):
        return "timeout"
    if isinstance(exc, ConnectionRefusedError):
        return "refused"
    if isinstance(exc, OSError) and exc.errno in (101, 113):  # ENETUNREACH, EHOSTUNREACH
        return "unreachable"
    return "error"


def tcp_check(host: str, port: int, timeout: float = 3.0) -> dict:
    """Resolve ``host`` and open a TCP connection to ``port``.

    Returns a dict with: host, port, ip, ok, status, latency_ms, error, hint.
    Never raises for network failures.
    """
    result = {
        "host": host,
        "port": port,
        "ip": None,
        "ok": False,
        "status": None,
        "latency_ms": None,
        "error": None,
    }
    try:
        infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
        ip = infos[0][4][0]
        result["ip"] = ip
        start = time.monotonic()
        with socket.create_connection((ip, port), timeout=timeout):
            pass
        result["latency_ms"] = round((time.monotonic() - start) * 1000, 1)
        result["ok"] = True
        result["status"] = "ok"
    except Exception as exc:  # noqa: BLE001 - every failure is reported, never raised
        result["status"] = _classify(exc)
        result["error"] = f"{type(exc).__name__}: {exc}"
    result["hint"] = HINTS[result["status"]]
    return result


def check_many(targets: list[tuple[str, int]], timeout: float = 3.0) -> list[dict]:
    """Run :func:`tcp_check` for every (host, port)."""
    return [tcp_check(host, port, timeout) for host, port in targets]


def local_network_info() -> dict:
    """What the infra team needs to open firewalls: this node's IP and DNS servers."""
    info = {"hostname": socket.gethostname(), "ip": None, "dns_servers": []}
    try:
        # No packet is sent: connect() on UDP only picks the outgoing interface.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            info["ip"] = s.getsockname()[0]
    except OSError:
        pass
    try:
        with open("/etc/resolv.conf", encoding="utf-8") as fh:
            info["dns_servers"] = [
                line.split()[1] for line in fh if line.startswith("nameserver")
            ]
    except OSError:
        pass
    return info
