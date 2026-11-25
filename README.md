# Pond

> [English README](README.en.md)

让本地 AI Agent 直接使用你日常浏览器里的标签页、登录态和网页工作流。

Pond 由两部分组成，没有任何第三方云端中转或隐藏采集：
* **`pond.exe`**：Rust 编译的单文件本机程序，同时提供本地中继（`127.0.0.1:19816`）、命令行工具、标准 stdio MCP 服务端，以及内置的 Google Flow 生图工作流。
* **Pond 浏览器扩展**：Chrome / Edge Manifest V3 扩展，通过一次性配对码与本机 HMAC-SHA256 握手建立持久化连接，重启浏览器也不用每次重复点弹窗授权。

---

## 为什么做 Pond

Chrome 从 136 版本开始限制了默认个人目录直接暴露远程调试端口，常见的两种做法各有卡点：
* **独立无头浏览器**：需要重新登录账号和过二次验证，日常工具网站的会话无法复用。
* **系统临时调试开关**：每次关闭重启浏览器都会复位，每次新连接还要手点允许。

Pond 把控制权留在你的浏览器扩展端：安装并输入一次 8 位配对码后，本机中继与扩展用随机共享密钥双向鉴权。AI 打开的页面默认收进可折叠的「Pond」标签组里；遇到登录、验证码或人工确认时，页面右上角会弹出交接卡片，等你手动处理完再点击继续。

---

## 快速上手（3 步）

### 1. 加载或安装扩展
* **正式用户**：在 Chrome 应用商店或 Microsoft Edge 外接加载商店搜索安装 **Pond**。
* **本地开发测试**：打开 `chrome://extensions`（或 `edge://extensions`），开启「开发者模式」，点击「加载已解压的扩展程序」，选择 `extension/dist` 目录。

### 2. 配置客户端与后台中继
在 PowerShell 运行：

```powershell
.\cli\target\release\pond.exe install --agent antigravity codex
```

支持同时写入配置：`antigravity`（`~/.gemini/config/mcp_config.json`）、`codex`（`~/.codex/config.toml`）、`claude`（`~/.claude.json`）、`cursor`（`~/.cursor/mcp.json`）或 `all`。

### 3. 完成一次配对

```powershell
.\cli\target\release\pond.exe pair
```

把终端输出的 8 位配对码（例如 `K7M9-P4X2`）填进浏览器右上角 Pond 扩展弹窗即可。配对后即使重启电脑，扩展也会自动重连。

---

## 常用命令行与内置 Google Flow

Pond 既能作为 MCP 服务挂给 AI 客户端，也能直接在命令行里运行：

```powershell
# 查看中继与已连接浏览器状态
pond status

# 打开网页并提取带 @e1 编号的精简交互树
pond open https://example.com --session demo
pond snapshot --session demo
pond click @e1 --session demo
pond screenshot --out page.png --session demo

# 内置 Google Flow 温热会话生图并自动落盘为本地 PNG/JPG
pond flow status
pond flow generate --prompt "极简木桌上的绿色小陶瓷青蛙，柔和晨光" --aspect 16:9 --quality 1k --out frog.png
```

---

## 安全与隐私边界

* **只监听本机回环**：HTTP/WebSocket 中继只绑定 `127.0.0.1`，HTTP 控制接口拦截所有带 `Origin` 头的跨站请求，并强制校验 `~/.pond/relay.token`。
* **无远程动态代码**：扩展包内不包含 `eval()` 或远程脚本加载，所有代码在发布包内自包含。
* **仅托管授权标签页**：禁止访问 `chrome://`、`edge://`、`file://` 等本地内部地址；接管的个人标签页在断开时只解除调试，不会替你关掉页面。

详见 [隐私政策](docs/privacy-policy.md) 与 [商店提审说明](docs/store-listing.md)。

---

## 本地构建

```powershell
# Rust 核心（需 MSVC + Cargo）
cargo test --manifest-path cli\Cargo.toml
cargo build --release --manifest-path cli\Cargo.toml

# 浏览器扩展（Node 22+ & pnpm）
cd extension
pnpm install
pnpm run typecheck && pnpm test
pnpm run build && pnpm run pack:store
```

---

## 开源协议

[MIT](LICENSE) — WhiteBox (`whiteboxlab`)
