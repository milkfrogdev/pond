# Privacy Policy — Pond Browser Extension

**Last updated:** 2026-11-26

## English

Pond is a local-first browser bridge developed by WhiteBox (`whiteboxlab`). It connects your Chromium-based browser to local AI development tools running on your own computer.

### 1. Data Collection and Transmission
* **No cloud servers or telemetry:** Pond does not send browsing history, page contents, cookies, credentials, screenshots, or usage analytics to any developer-operated server or third-party analytics service.
* **Local-only communication:** All commands and page snapshots travel exclusively over localhost (`127.0.0.1`) between the Pond browser extension and the local `pond` CLI/MCP process running on your machine.
* **Third-party AI services:** Any page content you explicitly ask a local AI client (such as Claude Code, Codex, Antigravity, or WorkBuddy) to read is governed solely by the model provider configured in that local client.

### 2. Local Storage
The Pond extension stores only the following data locally via `chrome.storage.local` and `chrome.storage.session`:
* Pairing identifier and shared HMAC secret generated during explicit one-time pairing.
* Extension preferences (relay port, theme, language, tab group color, auto-collapse, idle tab timeout).
* Ephemeral managed-tab session mapping (cleared when the browser closes).
* A rolling local buffer of the latest 50 action timestamps, hostnames, and durations for your personal activity view (can be cleared at any time).

### 3. Permissions Usage
Pond operates over pure Chrome DevTools Protocol (`chrome.debugger`) with zero `scripting` or `webNavigation` permissions:
* `debugger`, `tabs`, `tabGroups`, `storage`, `alarms`, `notifications`, and `<all_urls>` so agents can interact only with tabs you open or explicitly adopt.

### 4. Contact
Questions or security reports: `353775521+whiteboxlab@users.noreply.github.com` / `https://github.com/whiteboxlab/pond`

---

## 中文说明

Pond 是由 WhiteBox（`whiteboxlab`）开源的本地优先浏览器桥接扩展，仅用于在你的本机电脑上将浏览器连接至本地 AI 开发工具。

1. **零云端上传与遥测**：Pond 不设任何远程后端，不会将你的浏览历史、页面正文、Cookie、账号密码、截图或行为统计发送到开发者服务器或任何第三方分析服务。
2. **仅本机回环通信**：所有指令、交互快照与导出数据仅在本机 `127.0.0.1` 回环地址上流转于扩展与你本机运行的 `pond` 进程之间。
3. **最小权限集**：Pond 采用纯 CDP 架构，不申请 `scripting` 与 `webNavigation` 权限，仅保留 `debugger`、`tabs`、`tabGroups`、`storage`、`alarms`、`notifications` 与 `<all_urls>`，并显式拦截 `chrome://`、`edge://`、`file://` 等内部协议。
4. **本地存储内容**：仅在本机保存一次性配对密钥、外观/语言偏好与最近 50 条操作记录（可随时一键清空）。
5. **联系方式**：`353775521+whiteboxlab@users.noreply.github.com` / `https://github.com/whiteboxlab/pond`
