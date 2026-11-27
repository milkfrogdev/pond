# Chrome Web Store & Microsoft Edge Add-ons Submission Guide

## Store Listing Metadata

- **Extension Name:** Pond
- **Short Description (EN, <=132 chars):** Local AI Agent browser MCP bridge: let Claude Code, Codex, Antigravity & WorkBuddy automate your logged-in Chrome/Edge via CDP.
- **Short Description (ZH):** 本地 Agent 浏览器 MCP：让 Claude Code、Codex、Antigravity、WorkBuddy 自动操作你已登录的日常 Chrome/Edge，免重登、不抢焦点、支持人工接管。
- **Category:** Developer Tools
- **Official Homepage / Repo:** `https://github.com/whiteboxlab/pond`
- **Privacy Policy URL:** `https://github.com/whiteboxlab/pond/blob/main/docs/privacy-policy.md`

---

## Single Purpose Statement (Copy-Paste into CWS Dashboard)

> Pond has a single purpose: bridging a user's browser tabs to their own local AI coding/automation client running on `127.0.0.1` via an explicit pairing code, allowing automated inspection, interaction, screenshots, and user handoff on tabs opened or adopted by the user.

---

## Permission Justifications

- **`debugger`:** Required to execute all page inspection and trusted input events over pure Chrome DevTools Protocol (isolated-world DOM snapshots, clicks, keystrokes, text insertion, file uploads, dialog handling, and screenshots) without needing `chrome.scripting`.
- **`tabs` & `tabGroups`:** Required to open background agent tabs, group them cleanly under a collapsible `"Pond"` tab group, track child popup tabs, and let users adopt or release individual tabs from the popup.
- **`alarms`:** Required in Manifest V3 to keep the local `127.0.0.1` WebSocket connection healthy across Service Worker idle cycles and recycle stale temporary tabs.
- **`storage`:** Required to persist pairing credentials, relay port, theme, language, and the local 50-item activity log, plus ephemeral session-tab recovery state in `chrome.storage.session`.
- **`notifications`:** Required to alert the user when an agent pauses at a login, 2FA, or CAPTCHA screen awaiting human handoff.
- **`<all_urls>`:** Required because the user decides at runtime which local development servers (`localhost`) or web apps their local AI agent should inspect or interact with. Internal schemes (`chrome://`, `edge://`, `file://`, `devtools://`) are explicitly blocked.

---

## Pre-Submission Checklist

1. Package generated cleanly via `pnpm run build && pnpm run pack:store` (`release/pond-extension-store.zip`).
2. Confirm `manifest.json` contains no dev `"key"` field and no unused `scripting`/`webNavigation` permissions.
3. Confirm `dist/` contains zero remote `<script src="http...">` tags.
4. Upload `1280x800` screenshots of `popup.html` and `options.html` (light + dark mode, ZH + EN).
