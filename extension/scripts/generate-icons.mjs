import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "../public/icons");

// V3-C2: Obsidian Emerald tab-group browser card + precision cursor
export function buildPondIconSvg(size = 128) {
  const isMicro = size <= 16;
  const frameStroke = isMicro ? 3.2 : 2;
  const frameOpacity = isMicro ? "0.26" : "0.2";
  const dotR = isMicro ? 4.2 : 3.6;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="4" y="4" width="120" height="120" rx="28" fill="#0e1014"/>
  <rect x="5" y="5" width="118" height="118" rx="27" stroke="#ffffff" stroke-opacity="${frameOpacity}" stroke-width="${frameStroke}"/>
  <path d="M 75 34 C 75 29.6 78.6 26 83 26 L 96 26 C 100.4 26 104 29.6 104 34 L 104 46 L 75 46 Z" fill="#272b33"/>
  <path d="M 20 34 C 20 27.4 25.4 22 32 22 L 62 22 C 68.6 22 74 27.4 74 34 L 74 48 L 20 48 Z" fill="#10b981"/>
  <circle cx="34" cy="33" r="${dotR}" fill="#052e22"/>
  <path d="M 20 44 L 96 44 C 102.6 44 108 49.4 108 56 L 108 92 C 108 98.6 102.6 104 96 104 L 32 104 C 25.4 104 20 98.6 20 92 Z" fill="#f8fafc"/>
  <path d="M 48.5 55.5 L 60.4 92 L 63.8 79.3 L 75 92.8 L 80.6 88 L 69.4 74.5 L 82.5 73.5 Z" fill="#0e1014" stroke="#0e1014" stroke-width="1.6" stroke-linejoin="round"/>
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
console.log("Generated Pond V3-C2 obsidian-emerald icons (16, 32, 48, 128 PNG + SVG).");
