import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(EXT_ROOT, "dist");
const RELEASE_DIR = path.resolve(EXT_ROOT, "../release");
const ZIP_PATH = path.join(RELEASE_DIR, "pond-extension-store.zip");

if (!fs.existsSync(DIST_DIR)) {
  throw new Error(`dist/ not found at ${DIST_DIR}. Run 'pnpm run build' first.`);
}

const staging = fs.mkdtempSync(path.join(os.tmpdir(), "pond-store-"));
try {
  fs.cpSync(DIST_DIR, staging, { recursive: true });
  const manifestPath = path.join(staging, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  if ("key" in manifest) {
    delete manifest.key;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  }

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  if (fs.existsSync(ZIP_PATH)) {
    fs.unlinkSync(ZIP_PATH);
  }

  if (process.platform === "win32") {
    const tarExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    execFileSync(tarExe, ["-a", "-c", "-f", ZIP_PATH, "-C", staging, "."], { stdio: "inherit" });
  } else {
    execFileSync("zip", ["-r", ZIP_PATH, "."], { cwd: staging, stdio: "inherit" });
  }

  const stat = fs.statSync(ZIP_PATH);
  console.log(`Packed store zip: ${ZIP_PATH} (${stat.size} bytes)`);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
