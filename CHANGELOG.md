# Changelog

All notable changes to Pond are documented in this file.

## [0.2.0] - 2026-12-05

### Performance
- **Eliminated 600 ms compositor warmup & 220 ms post-click sleeps**: Replaced per-action `Page.captureScreenshot` warmup with cached per-tab `compositorState` tracking plus fused 1-shot click/hover delivery probes and `chrome.tabs.onCreated` event waiters, speeding up real form/click flows by **5×–14×**.
- **Compiled-once in-page DOM runtime (`window.__pondRt`)**: Injected once per isolated execution context (~40 B per subsequent CDP call instead of re-sending 12 KB JS), with `MutationObserver` + `takeRecords()` cached Shadow DOM / iframe discovery, main-document fast path, `maxElements` early exit, zero-reflow text extraction, and settled-box zero-wait stability tracking.
- **High-throughput Rust relay, client & lean MCP output**: Optimistic direct `POST /api/cmd` (removes redundant `GET /api/status` roundtrip), `TCP_NODELAY` on both client and relay (`NoDelayTcpListener`), lock-free `AtomicU64` browser activity updates, 15 s ping / 45 s liveness eviction with instant in-flight command fail-fast on WS disconnect, bounded `JoinSet` task reaping in MCP stdio, and compact text formatting for `pond_snapshot` & `pond_act(read)` (**~7.2× smaller MCP payloads**).

### Added
- **One-hop compound `navigate` & `tabs_open`**: Optional `wait_until="networkidle"`, `wait_for`, `wait_settle_ms` (DOM-quiet SPA readiness), and inline `return` (`read` | `markdown` | `links` | `snapshot`) eliminate 2–3 extra LLM roundtrips per page.
- **Multi-step `batch` & parallel `fetch_many`**: Execute up to 50 sequential actions in one roundtrip (`batch`) or extract up to 16 authenticated pages concurrently with automatic tab pool cleanup (`fetch_many`).
- **Richer `read`, `scroll`, `wait`, & `screenshot`**: `read` supports `markdown` and `links` formats; `scroll` auto-detects SPA inner scroll containers and `top`/`bottom`/`target`; `wait` supports pure delay, `text`, `url`, `condition`, and `state` (`visible`|`attached`|`hidden`|`detached`|`networkidle`|`settled`); `screenshot` supports `jpeg` & `webp` quality options.

### Fixed
- **Innermost `text=` & `:has-text()` ranking**: Prevents matching outer wrapper `<div>` elements instead of the real inner button/link.
- **Honest `tabs_open`**: Opening a URL on an existing session now opens a real tab at that URL and waits for load instead of returning a stale tab with a spoofed URL.
- **Snapshot & form accuracy**: Resolves `<label for>` and wrapping `<label>`, annotates `aria-checked`/`aria-expanded`/`aria-selected`/`required`, filters `sr-only` 1×1 ghosts, recovers detached `@eN` refs on same-URL re-mounts, verifies `fill` with React/Vue-compatible prototype-setter fallback, respects `e.preventDefault()` on `target="_blank"` links, fails loudly on missing explicit `read` `scope`, and clearly reports Chrome Web Store debugger restrictions.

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
