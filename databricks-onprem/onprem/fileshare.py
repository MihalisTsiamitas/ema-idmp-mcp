"""Read files from an on-prem Windows file share (SMB) inside a Databricks notebook.

Spark cannot read ``\\\\server\\share`` paths. This module copies the files
over SMB (pure Python, ``smbprotocol``) into a Unity Catalog Volume, where
Spark / pandas read them as usual.

Install on the cluster first:  %pip install smbprotocol
"""

from __future__ import annotations

import fnmatch
import os
import shutil
from datetime import datetime, timezone

CHUNK = 4 * 1024 * 1024


def parse_unc(path: str) -> tuple[str, str, str]:
    r"""Split ``\\server\share\dir\file.csv`` into (server, share, "dir\file.csv").

    Forward slashes are accepted too: ``//server/share/dir``.
    """
    p = path.replace("/", "\\")
    if not p.startswith("\\\\"):
        raise ValueError(f"Δεν είναι UNC path (\\\\server\\share\\...): {path!r}")
    parts = [x for x in p[2:].split("\\") if x]
    if len(parts) < 2:
        raise ValueError(f"Λείπει server ή share στο {path!r}")
    return parts[0], parts[1], "\\".join(parts[2:])


def _join(base: str, name: str) -> str:
    return base.rstrip("\\") + "\\" + name


class FileShare:
    """SMB session to one file server.

    ``username`` can be ``"user"`` (with ``domain``), ``"DOMAIN\\user"`` or
    ``"user@domain.local"``. ``port`` is 445 unless you go through a relay
    (see ``vm/portproxy.ps1``). ``encrypt=None`` lets the server decide;
    ``True`` forces SMB3 encryption.
    """

    def __init__(
        self,
        server: str,
        username: str,
        password: str,
        domain: str | None = None,
        port: int = 445,
        encrypt: bool | None = None,
    ) -> None:
        self.server = server
        self.port = port
        if domain and "\\" not in username and "@" not in username:
            username = f"{domain}\\{username}"
        self._username = username
        self._password = password
        self._encrypt = encrypt
        self._client = None

    def __repr__(self) -> str:
        return f"FileShare(server={self.server!r}, port={self.port}, user={self._username!r})"

    @property
    def client(self):
        if self._client is None:
            import smbclient  # from smbprotocol, imported lazily

            smbclient.register_session(
                self.server,
                username=self._username,
                password=self._password,
                port=self.port,
                encrypt=self._encrypt,
            )
            self._client = smbclient
        return self._client

    def unc(self, share: str, path: str = "") -> str:
        base = f"\\\\{self.server}\\{share}"
        return _join(base, path.replace("/", "\\").strip("\\")) if path else base

    def _check_server(self, unc_path: str) -> None:
        server, _, _ = parse_unc(unc_path)
        if server.lower() != self.server.lower():
            raise ValueError(
                f"Το path {unc_path!r} δείχνει στον {server!r}, ενώ η σύνδεση είναι "
                f"στον {self.server!r}"
            )

    def list(self, unc_dir: str, pattern: str = "*", recursive: bool = False) -> list[dict]:
        """Files under ``unc_dir`` matching ``pattern`` (case-insensitive glob)."""
        self._check_server(unc_dir)
        root = unc_dir.replace("/", "\\").rstrip("\\")
        out: list[dict] = []
        stack = [root]
        while stack:
            current = stack.pop()
            for entry in self.client.scandir(current):
                full = _join(current, entry.name)
                if entry.is_dir():
                    if recursive:
                        stack.append(full)
                    continue
                if not fnmatch.fnmatch(entry.name.lower(), pattern.lower()):
                    continue
                st = entry.stat()
                out.append(
                    {
                        "path": full,
                        "name": entry.name,
                        "relative": full[len(unc_dir.rstrip("\\/")) + 1 :],
                        "size": st.st_size,
                        "modified": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc),
                    }
                )
        return sorted(out, key=lambda f: f["relative"].lower())

    def open(self, unc_file: str, mode: str = "rb"):
        """File-like object, e.g. ``pd.read_excel(fs.open(path))``."""
        self._check_server(unc_file)
        return self.client.open_file(unc_file, mode=mode)

    def copy_to(self, unc_file: str, dest_path: str) -> str:
        """Copy one file to a local / Volume path (``/Volumes/cat/schema/vol/...``)."""
        os.makedirs(os.path.dirname(dest_path) or ".", exist_ok=True)
        with self.open(unc_file, "rb") as src, open(dest_path, "wb") as dst:
            shutil.copyfileobj(src, dst, CHUNK)
        return dest_path

    def sync_to_volume(
        self,
        unc_dir: str,
        volume_dir: str,
        pattern: str = "*",
        recursive: bool = False,
        only_changed: bool = True,
    ) -> list[dict]:
        """Copy matching files to ``volume_dir``, keeping sub-folders.

        With ``only_changed`` a file is skipped when the destination already
        has the same size and is not older than the source.
        """
        results = []
        for f in self.list(unc_dir, pattern, recursive):
            dest = os.path.join(volume_dir, *f["relative"].split("\\"))
            action = "copied"
            if only_changed and os.path.exists(dest):
                st = os.stat(dest)
                dest_mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc)
                if st.st_size == f["size"] and dest_mtime >= f["modified"]:
                    action = "skipped"
            if action == "copied":
                self.copy_to(f["path"], dest)
            results.append({**f, "dest": dest, "action": action})
        return results
