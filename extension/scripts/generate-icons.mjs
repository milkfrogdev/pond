import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "../public/icons");

function pt(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return [+(cx + r * Math.cos(rad)).toFixed(2), +(cy + r * Math.sin(rad)).toFixed(2)];
}

function openRingArc(cx, cy, r, gapStartDeg, gapEndDeg) {
  // Draw clockwise from gapEndDeg around to gapStartDeg (leaving gap in [gapStartDeg, gapEndDeg])
  const [x1, y1] = pt(cx, cy, r, gapEndDeg);
  const [x2, y2] = pt(cx, cy, r, gapStartDeg);
  const sweepSpan = (360 - (gapEndDeg - gapStartDeg)) % 360;
  const largeArc = sweepSpan > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}`;
}

function symmetricCursor(tx, ty, wingA, wingB, notchA, notchB, tailA, tailB) {
  const p = [
    [tx, ty],
    [tx + wingA, ty + wingB],
    [tx + notchA, ty + notchB],
    [tx + tailA, ty + tailB],
    [tx + tailB, ty + tailA],
    [tx + notchB, ty + notchA],
    [tx + wingB, ty + wingA],
  ];
  return `M ${p.map(([x, y]) => `${+x.toFixed(2)} ${+y.toFixed(2)}`).join(" L ")} Z`;
}

// Concept 18 final: whole-icon centered & concentric single-frame pure obsidian browser window
export function buildPondIconSvg(size = 128) {
  const isMicro = size <= 16;
  const isSmall = size <= 32;
  const cx = 63;
  const cy = 66; // centered in the whole 128x128 tile (optical balance with cursor tail)
  const innerW = isMicro ? 7.2 : isSmall ? 4.4 : 3.4;
  const outerW = isSmall ? 3.8 : 3.0;
  const barW = isMicro ? 3.6 : isSmall ? 2.4 : 1.7;
  const dotR = isMicro ? 4.2 : isSmall ? 3.4 : 3.0;

  const ripples = isMicro
    ? `<path d="${openRingArc(cx, cy, 23, 14, 76)}" stroke="#ffffff" stroke-width="${innerW}" stroke-linecap="round"/>`
    : `<path d="${openRingArc(cx, cy, 28, 17, 73)}" stroke="#ffffff" stroke-opacity="0.72" stroke-width="${outerW}" stroke-linecap="round"/>
  <path d="${openRingArc(cx, cy, 16.5, 13, 77)}" stroke="#ffffff" stroke-width="${innerW}" stroke-linecap="round"/>`;

  const cursorPath = isMicro
    ? symmetricCursor(cx + 1, cy + 1, 9.5, 30.5, 15, 22, 25.5, 32)
    : symmetricCursor(cx + 2, cy + 2, 9, 27, 14.5, 19.5, 23.5, 28.5);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="2" y="2" width="124" height="124" rx="28" fill="#08090c"/>
  <rect x="2.6" y="2.6" width="122.8" height="122.8" rx="27.4" stroke="#ffffff" stroke-opacity="0.09" stroke-width="1.2"/>
  <line x1="2" y1="28" x2="126" y2="28" stroke="#ffffff" stroke-opacity="0.16" stroke-width="${barW}"/>
  <circle cx="22" cy="16.5" r="${dotR}" fill="#ffffff"/>
  <circle cx="34" cy="16.5" r="${dotR}" fill="#ffffff"/>
  ${ripples}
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
console.log("Generated sleek pure-obsidian single-frame icons (16, 32, 48, 128 PNG + SVG).");
