# Android-MCP — setup notes

Upstream: <https://github.com/CursorTouch/Android-MCP> (MIT).
PyPI package: `android-mcp`. Bridges an LLM to an Android device over ADB +
Android's Accessibility API (no screenshots/OCR needed).

Unrelated to the `ema-idmp` server in this repo — kept here only as install
documentation, since it was set up from this workspace.

## Requirements

- Python 3.13 (`uv`/`uvx` will fetch it automatically — no system install needed)
- `uv` ≥ 0.5 on PATH
- ADB. The `adbutils` dependency ships its own `adb` binary, so a separate
  Platform-Tools install is optional.
- An Android 10+ device or emulator, USB debugging on, authorised
  (`adb devices` must show it as `device`, not `unauthorized`)

## Register the server

Claude Code (any OS):

```bash
claude mcp add android-mcp --scope user -- uvx --python 3.13 android-mcp
claude mcp list          # expect: android-mcp - ✓ Connected
```

Claude Desktop on Windows — merge into
`%APPDATA%\Claude\claude_desktop_config.json`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "android-mcp": {
      "command": "uvx",
      "args": ["--python", "3.13", "android-mcp"]
    }
  }
}
```

If `uvx` is not resolvable from Claude Desktop's environment, use the absolute
path, e.g. `C:\\Users\\<YOU>\\.local\\bin\\uvx.exe`.

### WiFi ADB

```json
{
  "mcpServers": {
    "android-mcp": {
      "command": "uvx",
      "args": ["--python", "3.13", "android-mcp"],
      "env": {
        "ANDROID_MCP_CONNECTION": "wifi",
        "ANDROID_MCP_HOST": "192.168.1.3"
      }
    }
  }
}
```

Pair the device first (`adb pair <host>:<port>` on Android 11+, then
`adb connect <host>:5555`).

### Device selection

CLI flags: `--device SERIAL|HOST:PORT`, `--wifi [HOST]`, `--usb [SERIAL]`,
`--connection auto|usb|wifi`.
Env vars: `ANDROID_MCP_DEVICE`, `ANDROID_MCP_CONNECTION`, `ANDROID_MCP_HOST`.

## Tools exposed

Verified against **v3.4.6** by driving the server over stdio JSON-RPC
(`tools/list`), not copied from the upstream README — which is stale and still
documents the older `*-Tool` names (`State-Tool` now answers
`Unknown tool`). Actual set:

`ListDevices`, `ConnectDevice`, `Device`, `Snapshot` (device + UI element
snapshot), `Click`, `ClickBySelector`, `LongClick`, `Swipe`, `Type`, `Drag`,
`Press`, `Notification`, `Wait`, `WaitForElement`.

Note there is **no** `Shell-Tool` in 3.4.6 despite the README listing one — the
server does not expose arbitrary `adb shell` execution.

## Caveats

- Device connection is lazy: the server starts and reports healthy with no
  device attached. Every tool call then fails until `adb devices` lists one.
  A green "Connected" in `claude mcp list` proves the process starts, not that
  a phone is reachable. Observed with no device: `ListDevices` returns
  "No devices found…", `Snapshot` errors with "No device configured."
- Typical latency is 2–4 s per action.
- On a WDAC-locked machine, `uvx` downloading and executing a Python
  interpreter and wheels may be blocked by policy; in that case install
  Python 3.13 and the package through an approved channel and point the
  MCP config at that interpreter instead.
