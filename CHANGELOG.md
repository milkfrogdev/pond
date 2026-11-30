# Changelog

All notable changes to Pond are documented in this file.

## [0.1.1] - 2026-11-30

### Improved
- **Tab group UX & background tab protection**:
  - Keep the Pond tab group pinned at the far left of the tab strip (immediately after pinned tabs) and display live tab counts (`Pond N`).
  - Automatically collapse the Pond tab group whenever focus leaves it (unless a tab is actively waiting on human `handoff`), expand on `handoff`, and settle back after resuming.
  - Mark agent-created tabs `autoDiscardable: false`, skip grouping popup windows, respect user-claimed tabs (pinned or dragged out of the group), block additional internal URL schemes (`chrome-untrusted://`, `chrome-search://`, `filesystem:`), and guard against oversized WebSocket payloads (>32 MB).
- **Windows background relay & Task Scheduler reliability**:
  - Register `PondRelay` via current-user scoped `Register-ScheduledTask` (`-AtLogOn -User`, `-RunLevel Limited`, battery-safe, unlimited execution time `PT0S`) so `pond install` / `pond relay install` works without Administrator elevation.
  - Protect the user's primary `PondRelay` task when running `pond --home <sandbox> uninstall`.
  - Prefer starting the registered `PondRelay` task on default Windows installs (immune to parent Job Object termination), falling back to native Win32 `CreateProcessW` with `bInheritHandles = FALSE`, `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB`.

## [0.1.0] - 2026-11-26

### Added
- **Rust single-binary CLI, local relay & concurrent stdio MCP server** (`pond.exe`):
  - Loopback HTTP/WebSocket relay (`127.0.0.1:19816`) with Bearer token auth, CSRF `Origin` guard, and HMAC-SHA256 extension challenge-response handshake.
  - Concurrent JSON-RPC stdio MCP server (`pond_status`, `pond_tabs`, `pond_navigate`, `pond_snapshot`, `pond_act`, `pond_screenshot`, `pond_handoff`).
  - Automatic client setup for Antigravity, Codex, Claude Code, and Cursor (`pond install` / `pond uninstall`).
  - Native Windows Task Scheduler registration without PowerShell/VBS wrappers (`--background` console detach) and `pond doctor` environment diagnostics.
- **Pure-CDP Manifest V3 Chrome/Edge extension**:
  - Zero `chrome.scripting` or `webNavigation` permissions; unified isolated-world CDP execution with `chrome.storage.session` Service Worker sleep recovery.
  - Shadow DOM & same-origin nested `iframe` piercing `@e1..@eN` snapshots (`viewport_only`, `scope`, password masking, stale-ref detection).
  - Stable dual-read click targeting with occlusion guard, non-blocking native JS `alert`/`confirm`/`prompt` handling (`dialog`), `target="_blank"` child tab tracking, local file `upload`, `select`, `read`, `hover`, `scroll`, modifier key combos (`Control+K`), Blob download capture, and Shadow DOM human handoff banner.
  - Bilingual (Chinese / English) Popup and Console UI with light/dark/system themes and live tab/activity monitoring.
- **Reproducible E2E regression suite (`tests/e2e/`)**:
  - 20-scenario local deterministic fixture suite + 12-site real-world regression matrix.
