import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "../public/icons");

// Concept 18 refined: Obsidian Monochrome minimal browser window + concentric pond ripples + precision cursor
export function buildPondIconSvg(size = 128) {
  const isMicro = size <= 16;
  const isSmall = size <= 32;
  const frameStroke = isMicro ? 7.6 : isSmall ? 5.6 : 4.2;
  const barStroke = isMicro ? 5.6 : isSmall ? 4.2 : 3.2;
  const dotR = isMicro ? 3.8 : isSmall ? 3.1 : 2.6;

  const ripples = isMicro
    ? `<circle cx="60" cy="71" r="17" stroke="#f8fafc" stroke-opacity="0.92" stroke-width="7.2"/>`
    : `<circle cx="61" cy="71" r="22" stroke="#f8fafc" stroke-opacity="${isSmall ? "0.45" : "0.34"}" stroke-width="${isSmall ? 4.6 : 4.0}"/>
  <circle cx="61" cy="71" r="12.5" stroke="#f8fafc" stroke-opacity="0.92" stroke-width="${isSmall ? 5.2 : 4.6}"/>`;

  const cursorPath = isMicro
    ? "M 59 69 L 69 98 L 74.5 89.5 L 83.5 98.5 L 89 93 L 80 84 L 88.5 78.5 Z"
    : "M 61 71 L 69.5 95.5 L 73.8 88.5 L 81.5 96.2 L 86.2 91.5 L 78.5 83.8 L 85.5 79.5 Z";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <defs>
    <clipPath id="pond-win-clip">
      <rect x="20" y="22" width="88" height="84" rx="14"/>
    </clipPath>
  </defs>
  <rect x="3" y="3" width="122" height="122" rx="28" fill="#0b0d12" stroke="#2c313d" stroke-width="2.2"/>
  <rect x="20" y="22" width="88" height="84" rx="14" fill="#10131a"/>
  <rect x="20" y="22" width="88" height="20" fill="#1b202b" clip-path="url(#pond-win-clip)"/>
  <line x1="20" y1="42" x2="108" y2="42" stroke="#94a3b8" stroke-opacity="0.68" stroke-width="${barStroke}"/>
  <circle cx="32.5" cy="32" r="${dotR}" fill="#f8fafc"/>
  <circle cx="43.5" cy="32" r="${dotR}" fill="#94a3b8"/>
  <rect x="20" y="22" width="88" height="84" rx="14" stroke="#cbd5e1" stroke-width="${frameStroke}"/>
  ${ripples}
  <path d="${cursorPath}" fill="#10131a" stroke="#10131a" stroke-width="${isMicro ? 8.5 : 7.0}" stroke-linejoin="round"/>
  <path d="${cursorPath}" fill="#ffffff"/>
</svg>\n`;
}

function findChromeBinary() {
  const candidates =
    process.platform === "win32"
      ? [
          process.env.CHROME_PATH,
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            process.env.CHROME_PATH,
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error("Chrome/Edge executable not found. Set CHROME_PATH to rasterize SVG icons.");
}

async function rasterizeWithChromeCdp(sizes) {
  const chromeExe = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-icon-"));
  const proc = spawn(
    chromeExe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let wsUrl = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out starting headless Chrome")), 12_000);
    proc.stderr.on("data", (chunk) => {
      const m = String(chunk).match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsUrl = m[1];
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early with code ${code}`));
    });
  });

  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const onMsg = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== id) return;
        ws.removeEventListener("message", onMsg);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      };
      ws.addEventListener("message", onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

  try {
    await send("Page.enable");
    await send("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });

    for (const size of sizes) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: size,
        height: size,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const svgText = buildPondIconSvg(size).replace(
        "<svg ",
        `<svg width="${size}" height="${size}" `,
      );
      const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">${svgText}</body></html>`;
      const frame = await send("Page.getFrameTree");
      await send("Page.setDocumentContent", {
        frameId: frame.frameTree.frame.id,
        html,
      });
      await new Promise((r) => setTimeout(r, 60));
      const shot = await send("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width: size, height: size, scale: 1 },
      });
      fs.writeFileSync(path.join(ICONS_DIR, `icon-${size}.png`), Buffer.from(shot.data, "base64"));
    }
  } finally {
    ws.close();
    proc.kill();
    await new Promise((r) => setTimeout(r, 250));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
fs.writeFileSync(path.join(ICONS_DIR, "icon.svg"), buildPondIconSvg(128), "utf-8");
await rasterizeWithChromeCdp([16, 32, 48, 128]);
console.log("Generated refined Concept 18 Obsidian Browser-Ripple icons (16, 32, 48, 128 PNG + SVG).");
