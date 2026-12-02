# Security Policy

## Local Security Model

Pond is designed to run strictly on your local machine (`127.0.0.1`) with explicit trust boundaries:

1. **Loopback-only binding**: The local HTTP/WebSocket relay binds exclusively to `127.0.0.1` and never listens on `0.0.0.0` or LAN interfaces.
2. **Bearer token + CSRF Origin guard**: Every `/api/*` HTTP endpoint requires `Authorization: Bearer <token>` (256-bit random token stored in `~/.pond/relay.token`) and rejects any request carrying an `Origin` header (`403 Forbidden`) to block cross-site browser requests.
3. **One-time pairing + HMAC-SHA256 handshake**: The browser extension only connects after you enter an 8-character pairing code generated in your local CLI (`pond pair`, expires in 10 minutes, max 5 failed attempts). Subsequent reconnects authenticate via challenge-response HMAC-SHA256 using a 256-bit shared secret.
4. **WebSocket origin restriction**: `/ws` upgrades reject any browser `Origin` other than `chrome-extension://` or `extension://`.
5. **Internal scheme blocklist**: `chrome://`, `chrome-extension://`, `edge://`, `devtools://`, `file://`, `view-source:`, and `about:config` are blocked from navigation and tab adoption.
6. **Password masking**: `snapshot` masks `<input type="password">` and `one-time-code` field values (`[masked]`).
7. **Adopted tab protection**: Tabs you explicitly adopt are never closed by idle recycling or `tabs_group_close` — Pond only detaches the debugger.

## Reporting a Vulnerability

Please do **not** open a public GitHub Issue for security vulnerabilities.

Please report security vulnerabilities via GitHub Private Vulnerability Reporting (Security Advisories) on `whiteboxlab/pond` (`https://github.com/whiteboxlab/pond/security/advisories/new`). You will receive an acknowledgement within 72 hours.
