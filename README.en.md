# Pond

> [中文文档](README.md)

Connect your everyday Chromium browser—tabs, active logins, and web workflows—directly to local AI agents via a single native binary and a Manifest V3 extension.

Pond consists of two self-contained components with zero cloud relay or telemetry:
* **`pond.exe`**: A single Rust binary providing the local HTTP/WebSocket relay (`127.0.0.1:19816`), a token-lean CLI, a standard stdio MCP server, client config installers, and a built-in Google Flow image generation workflow.
* **Pond Browser Extension**: A Chrome Web Store & Microsoft Edge Add-ons compliant MV3 extension using `chrome.debugger`, explicit one-time pairing codes, HMAC-SHA256 reconnect authentication, collapsible `"Pond"` tab groups, and interactive human handoff cards.

---

## Quick Start

1. **Load or install the extension**:
   * Install **Pond** from the Chrome Web Store / Edge Add-ons, or enable Developer Mode in `chrome://extensions` and load `extension/dist` unpacked.
2. **Register Pond with your AI clients** (`antigravity`, `codex`, `claude`, `cursor`, or `all`):
   ```powershell
   .\cli\target\release\pond.exe install --agent antigravity codex
   ```
3. **Pair once**:
   ```powershell
   .\cli\target\release\pond.exe pair
   ```
   Paste the 8-character pairing code into the Pond extension popup. After pairing once, Pond reconnects automatically across browser and OS restarts without per-connection prompts.

---

## CLI & Built-in Google Flow Workflow

```powershell
pond status
pond open https://example.com --session demo
pond snapshot --session demo
pond click @e1 --session demo
pond screenshot --out page.png --session demo

# Built-in warm-session Google Flow generator (lossless local PNG/JPG export)
pond flow status
pond flow generate --prompt "A tiny ceramic frog on an oat-white desk, soft daylight" --aspect 16:9 --quality 1k --out frog.png
```

---

## Security & Architecture

* **Localhost-only binding**: The relay listens strictly on `127.0.0.1`, rejects cross-origin HTTP requests (`Origin` header present), and requires a per-machine Bearer token (`~/.pond/relay.token`).
* **Self-contained MV3 extension**: Zero `eval()`, zero `new Function()`, and zero remote script loading.
* **Explicit tab ownership**: Internal browser schemes (`chrome://`, `edge://`, `file://`) are blocked; adopted user tabs are only detached on release rather than closed.

See [Privacy Policy](docs/privacy-policy.md) and [Store Listing Guide](docs/store-listing.md).

---

## License

[MIT](LICENSE) — WhiteBox (`whiteboxlab`)
