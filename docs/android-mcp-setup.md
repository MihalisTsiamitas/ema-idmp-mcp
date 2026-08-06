# Android-MCP — setup notes

Upstream: <https://github.com/CursorTouch/Android-MCP> (MIT).
PyPI package: `android-mcp`. Bridges an LLM to an Android device over ADB +
Android's Accessibility API (no screenshots/OCR needed).

Unrelated to the `ema-idmp` server in this repo — kept here only as install
documentation, since it was set up from this workspace.

## Architecture

The server runs on the **host**, not on the phone. It drives the device over
ADB; nothing is installed on the phone as an app. On the first
`ConnectDevice`, uiautomator2 3.7 pushes `u2.jar` to `/data/local/tmp/` and
runs it via `app_process` (`uiautomator2/core.py:78`) — so despite the
upstream README's mention of the Accessibility API, there is **no APK to
install and no accessibility service to enable by hand**.

## Requirements

- Python 3.13 (`uv`/`uvx` will fetch it automatically — no system install needed)
- `uv` ≥ 0.5 on PATH
- **Android SDK Platform-Tools on the host PATH.** The bundled `adbutils` adb
  is *not* sufficient: `android_mcp/mobile/service.py:19` shells out to
  `adb` via `subprocess.run(['adb', 'devices'])` and raises
  "adb not found" if it is not resolvable.
- An Android 10+ device or emulator, USB debugging on, authorised
  (`adb devices` must show it as `device`, not `unauthorized`)

## Phone-side setup

1. Settings → About phone → tap **Build number** 7× to unlock Developer options
2. Developer options → **USB debugging** ON
3. Connect a **data** USB cable (charge-only cables show nothing at all)
4. Accept the "Allow USB debugging?" prompt on the phone, ticking
   "Always allow from this computer"
5. `adb devices` must list the serial with state `device`.
   `unauthorized` = step 4 was not accepted.

Xiaomi/Redmi/POCO, Oppo, Realme and Vivo additionally need **"USB debugging
(Security settings)"** enabled, otherwise the device is visible but taps and
swipes are silently dropped. That toggle requires a signed-in vendor account
and a SIM in the phone.

Wireless (Android 11+): Developer options → Wireless debugging → Pair device
with pairing code → `adb pair HOST:PORT`, enter the code, then
`adb connect HOST:5555`.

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
