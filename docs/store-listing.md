# Chrome Web Store & Microsoft Edge Add-ons Submission Guide

## Store Listing Metadata

- **Extension Name:** Pond
- **Short Description (EN, <=132 chars):** Connect your browser to local AI agents via MCP and CLI with explicit pairing, tab grouping, and visual handoff controls.
- **Short Description (ZH):** 将日常浏览器安全桥接至本地 AI Agent（MCP / CLI），支持一次配对免重复弹窗、标签自动分组与人工接管确认。
- **Category:** Developer Tools
- **Official Homepage / Repo:** `https://github.com/whiteboxlab/pond` (or `https://example.com`)
- **Privacy Policy URL:** Host `docs/privacy-policy.md` at `https://example.com/pond/privacy` or GitHub Pages before submitting.

---

## Single Purpose Statement (Copy-Paste into CWS Dashboard)

> Pond has a single purpose: bridging a user's browser tabs to their own local AI coding/automation client running on `127.0.0.1` via an explicit pairing code, allowing automated inspection, interaction, screenshots, and user handoff on tabs opened or adopted by the user.

---

## Permission Justifications

- **`debugger`:** Required to dispatch trusted CDP input events (clicks, keystrokes, text insertion on rich editors), evaluate expressions in isolated/page contexts on user command, and capture full screenshots.
- **`tabs` & `tabGroups`:** Required to open background agent tabs, group them cleanly under a collapsible `"Pond"` tab group, and let users adopt or release individual tabs from the popup.
- **`scripting`:** Required to inject bundled, self-contained DOM snapshot helpers, local Blob capture hooks, and the Shadow DOM human-handoff confirmation card into managed tabs (zero remote code).
- **`webNavigation`:** Required to observe navigation completion in agent-managed tabs.
- **`alarms`:** Required in Manifest V3 to keep the local localhost WebSocket connection healthy across Service Worker idle cycles and recycle stale temporary tabs.
- **`storage`:** Required to persist pairing credentials, relay port, theme, and the local 50-item activity log.
- **`notifications`:** Required to alert the user when an agent pauses at a login, 2FA, or CAPTCHA screen awaiting human handoff.
- **`<all_urls>`:** Required because the user decides at runtime which local development servers (`localhost`) or web apps their local AI agent should inspect or interact with. Internal schemes (`chrome://`, `edge://`, `file://`) are explicitly blocked.

---

## Pre-Submission Checklist

1. Package generated cleanly via `pnpm run build && pnpm run pack:store` (`release/pond-extension-store.zip`).
2. Confirm `manifest.json` contains no dev `"key"` field.
3. Confirm `dist/` contains zero `eval(`, `new Function(`, or external `<script src="http...">` tags.
4. Upload `1280x800` screenshots of `popup.html` and `options.html` (light + dark mode) generated during visual audit.
