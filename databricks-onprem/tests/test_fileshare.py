import io
import os
import sys
import time
import types

import pytest

from onprem.fileshare import FileShare, parse_unc


# -- parse_unc -------------------------------------------------------------

def test_parse_unc_backslashes():
    assert parse_unc(r"\\fs01\Share\Exports\a.csv") == ("fs01", "Share", r"Exports\a.csv")


def test_parse_unc_forward_slashes_and_trailing():
    assert parse_unc("//fs01/Share/Exports/") == ("fs01", "Share", "Exports")


def test_parse_unc_share_root():
    assert parse_unc(r"\\fs01\Share") == ("fs01", "Share", "")


@pytest.mark.parametrize("bad", [r"C:\data", r"\\fs01", "fs01/Share"])
def test_parse_unc_rejects(bad):
    with pytest.raises(ValueError):
        parse_unc(bad)


# -- fake smbclient: a dict-backed file server --------------------------------

class FakeStat:
    def __init__(self, size, mtime):
        self.st_size = size
        self.st_mtime = mtime


class FakeEntry:
    def __init__(self, name, is_dir, data=b"", mtime=0.0):
        self.name = name
        self._is_dir = is_dir
        self._stat = FakeStat(len(data), mtime)

    def is_dir(self):
        return self._is_dir

    def stat(self):
        return self._stat


def make_fake_smbclient(tree):
    r"""tree: {r"\\fs01\Share\dir": {"a.csv": (b"..", mtime), "sub": {...}}}"""
    mod = types.ModuleType("smbclient")
    mod.sessions = []

    def lookup(path):
        for root, node in tree.items():
            if path.lower() == root.lower():
                return node
            if path.lower().startswith(root.lower() + "\\"):
                for part in path[len(root) + 1 :].split("\\"):
                    node = node[part]
                return node
        raise FileNotFoundError(path)

    def register_session(server, **kw):
        mod.sessions.append((server, kw))

    def scandir(path):
        node = lookup(path)
        for name, value in node.items():
            if isinstance(value, dict):
                yield FakeEntry(name, True)
            else:
                yield FakeEntry(name, False, value[0], value[1])

    def open_file(path, mode="rb"):
        return io.BytesIO(lookup(path)[0])

    mod.register_session = register_session
    mod.scandir = scandir
    mod.open_file = open_file
    return mod


@pytest.fixture
def share(monkeypatch):
    t0 = time.time() - 3600
    tree = {
        r"\\fs01\Share\Exports": {
            "a.csv": (b"id,x\n1,2\n", t0),
            "B.CSV": (b"id,x\n3,4\n", t0),
            "notes.txt": (b"hello", t0),
            "2026": {"c.csv": (b"id,x\n5,6\n", t0)},
        }
    }
    fake = make_fake_smbclient(tree)
    monkeypatch.setitem(sys.modules, "smbclient", fake)
    fs = FileShare("fs01", "svc_reader", "pw", domain="CORP")
    return fs, fake


def test_session_uses_domain_user_and_port(share):
    fs, fake = share
    fs.list(r"\\fs01\Share\Exports")
    server, kw = fake.sessions[0]
    assert server == "fs01"
    assert kw["username"] == "CORP\\svc_reader"
    assert kw["port"] == 445
    assert kw["encrypt"] is None
    assert "pw" not in repr(fs)


def test_upn_username_left_alone(monkeypatch):
    fs = FileShare("fs01", "svc@corp.local", "pw", domain="CORP")
    assert fs._username == "svc@corp.local"


def test_list_pattern_is_case_insensitive(share):
    fs, _ = share
    names = [f["relative"] for f in fs.list(r"\\fs01\Share\Exports", "*.csv")]
    assert names == ["a.csv", "B.CSV"]


def test_list_recursive(share):
    fs, _ = share
    names = [f["relative"] for f in fs.list(r"\\fs01\Share\Exports", "*.csv", recursive=True)]
    assert names == [r"2026\c.csv", "a.csv", "B.CSV"]


def test_list_other_server_rejected(share):
    fs, _ = share
    with pytest.raises(ValueError):
        fs.list(r"\\other\Share\Exports")


def test_sync_copies_then_skips(share, tmp_path):
    fs, _ = share
    first = fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "*.csv", recursive=True)
    assert [r["action"] for r in first] == ["copied"] * 3
    assert (tmp_path / "2026" / "c.csv").read_bytes() == b"id,x\n5,6\n"
    assert (tmp_path / "a.csv").read_bytes() == b"id,x\n1,2\n"

    second = fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "*.csv", recursive=True)
    assert [r["action"] for r in second] == ["skipped"] * 3


def test_sync_recopies_changed_size(share, tmp_path):
    fs, _ = share
    fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "a.csv")
    (tmp_path / "a.csv").write_bytes(b"x")  # different size from the source
    again = fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "a.csv")
    assert again[0]["action"] == "copied"
    assert (tmp_path / "a.csv").read_bytes() == b"id,x\n1,2\n"


def test_sync_without_only_changed_always_copies(share, tmp_path):
    fs, _ = share
    fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "a.csv")
    again = fs.sync_to_volume(r"\\fs01\Share\Exports", str(tmp_path), "a.csv", only_changed=False)
    assert again[0]["action"] == "copied"


def test_open_reads_bytes(share):
    fs, _ = share
    with fs.open(r"\\fs01\Share\Exports\notes.txt") as fh:
        assert fh.read() == b"hello"
