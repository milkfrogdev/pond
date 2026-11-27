export type ThemePreference = "auto" | "light" | "dark";
export type LocalePreference = "auto" | "zh" | "en";
export type TabGroupColor = "green" | "blue" | "grey";
export type IdleRecycleMinutes = 10 | 30 | 60 | 0;

export interface PondSettings {
  relayPort: number;
  theme: ThemePreference;
  locale: LocalePreference;
  groupColor: TabGroupColor;
  autoCollapseGroup: boolean;
  idleMinutes: IdleRecycleMinutes;
}

export interface PairingCredentials {
  browserId: string;
  browserName: string;
  sharedSecret: string;
}

export interface ManagedTabInfo {
  tabId: number;
  session: string;
  title: string;
  url: string;
  adopted: boolean;
  handoffActive: boolean;
  lastUsedAt: number;
}

export interface ActivityLogItem {
  id: string;
  time: string;
  action: string;
  host: string;
  ok: boolean;
  durationMs?: number;
  detail?: string;
}

export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

export interface PondRuntimeStatus {
  connectionState: ConnectionState;
  lastError?: string;
  paired: boolean;
  browserId?: string;
  browserName?: string;
  relayPort: number;
  tabs: ManagedTabInfo[];
}

export type RelayToExt =
  | { type: "challenge"; nonce: string }
  | { type: "pair_ok"; browser_id: string; shared_secret: string }
  | { type: "pair_err"; reason: string }
  | { type: "auth_ok"; browser_id: string }
  | { type: "auth_err"; reason: string }
  | { type: "ping"; ts: number }
  | { type: "cmd"; id: string; method: string; params: Record<string, unknown> };

export type ExtToRelay =
  | {
      type: "pair_request";
      code: string;
      browser_name: string;
      extension_version: string;
    }
  | {
      type: "auth";
      browser_id: string;
      hmac: string;
      browser_name: string;
      extension_version: string;
    }
  | { type: "pong"; ts: number }
  | {
      type: "cmd_result";
      id: string;
      ok: boolean;
      result?: unknown;
      error?: string;
    };

export function normalizePairingCode(raw: string): string {
  const trimmed = raw.trim();
  const embedded = trimmed.match(/\b([A-Za-z0-9]{4})[-\s]?([A-Za-z0-9]{4})\b/);
  if (embedded && trimmed.length > 10) {
    return `${embedded[1]}${embedded[2]}`.toUpperCase();
  }
  return trimmed
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
}

export function formatPairingCode(raw: string): string {
  const clean = normalizePairingCode(raw).slice(0, 8);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeHmacHex(secretHex: string, message: string): Promise<string> {
  const keyBytes = hexToBytes(secretHex);
  const keyCopy = new Uint8Array(keyBytes.length);
  keyCopy.set(keyBytes);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const encoded = new TextEncoder().encode(message);
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoded);
  return bytesToHex(new Uint8Array(signature));
}
