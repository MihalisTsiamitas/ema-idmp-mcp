import socket

import pytest

from onprem.net import check_many, local_network_info, parse_targets, tcp_check


def test_parse_targets_mixed_separators_and_default_port():
    text = "sql01.corp.local:1433, fs01:445;10.0.0.5\nsql02"
    assert parse_targets(text) == [
        ("sql01.corp.local", 1433),
        ("fs01", 445),
        ("10.0.0.5", 1433),
        ("sql02", 1433),
    ]


def test_parse_targets_custom_default_port():
    assert parse_targets("fs01", default_port=445) == [("fs01", 445)]


@pytest.mark.parametrize("bad", ["host:abc", "host:0", "host:70000", ":1433"])
def test_parse_targets_rejects_bad_input(bad):
    with pytest.raises(ValueError):
        parse_targets(bad)


def test_tcp_check_ok_against_local_listener():
    with socket.socket() as srv:
        srv.bind(("127.0.0.1", 0))
        srv.listen()
        port = srv.getsockname()[1]
        r = tcp_check("127.0.0.1", port)
    assert r["ok"] is True
    assert r["status"] == "ok"
    assert r["ip"] == "127.0.0.1"
    assert r["latency_ms"] is not None


def test_tcp_check_refused():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]  # bound but not listening -> refused
        r = tcp_check("127.0.0.1", port)
    assert r["ok"] is False
    assert r["status"] == "refused"
    assert "πόρτα" in r["hint"]


def test_tcp_check_dns_failure():
    r = tcp_check("no-such-host.invalid", 1433)
    assert r["status"] == "dns"
    assert r["ip"] is None
    assert "DNS" in r["hint"]


def test_tcp_check_timeout(monkeypatch):
    def fake_connect(*_a, **_k):
        raise socket.timeout("timed out")

    monkeypatch.setattr(socket, "create_connection", fake_connect)
    r = tcp_check("127.0.0.1", 1433, timeout=0.1)
    assert r["status"] == "timeout"
    assert "VNet" in r["hint"]


def test_check_many_keeps_order():
    results = check_many([("no-such-host.invalid", 1), ("no-such-host.invalid", 2)])
    assert [r["port"] for r in results] == [1, 2]


def test_local_network_info_shape():
    info = local_network_info()
    assert set(info) == {"hostname", "ip", "dns_servers"}
