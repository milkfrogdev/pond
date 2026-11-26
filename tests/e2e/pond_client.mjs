import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveRelayPort() {
  const raw = (process.env.POND_PORT || "").trim();
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : 19816;
}

export function resolvePondToken() {
  const candidates = [];
  if (process.env.POND_HOME && process.env.POND_HOME.trim()) {
    candidates.push(process.env.POND_HOME.trim());
  }
  candidates.push(path.join(os.homedir(), ".pond"));
  candidates.push(path.resolve("D:\\study\\pond\\cli\\target\\pond-home"));

  for (const dir of candidates) {
    const tokFile = path.join(dir, "relay.token");
    if (fs.existsSync(tokFile)) {
      const tok = fs.readFileSync(tokFile, "utf8").trim();
      if (tok) return { token: tok, home: dir };
    }
  }
  throw new Error(
    `Cannot find relay.token in ${candidates.join(", ")}. Set POND_HOME or start Pond relay first.`,
  );
}

export class PondTestClient {
  constructor() {
    const { token, home } = resolvePondToken();
    this.token = token;
    this.home = home;
    this.port = resolveRelayPort();
    this.baseUrl = `http://127.0.0.1:${this.port}`;
  }

  async rawFetch(endpoint, init = {}) {
    return fetch(`${this.baseUrl}${endpoint}`, init);
  }

  async status() {
    const resp = await this.rawFetch("/api/status", {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!resp.ok) {
      throw new Error(`GET /api/status HTTP ${resp.status}`);
    }
    return resp.json();
  }

  async cmd(method, params = {}, timeoutMs = 30_000) {
    const resp = await this.rawFetch("/api/cmd", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params, timeout_ms: timeoutMs }),
    });
    const data = await resp.json();
    if (!data.ok) {
      throw new Error(data.error || `Pond command '${method}' failed`);
    }
    return data.result;
  }

  async expectCmdFail(method, params = {}, timeoutMs = 15_000) {
    const resp = await this.rawFetch("/api/cmd", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params, timeout_ms: timeoutMs }),
    });
    const data = await resp.json();
    if (data.ok) {
      throw new Error(`Expected '${method}' to fail, but succeeded with ${JSON.stringify(data.result)}`);
    }
    return data.error || "";
  }
}

export function assert(cond, msg) {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}
