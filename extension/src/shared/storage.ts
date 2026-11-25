import type {
  ActivityLogItem,
  PairingCredentials,
  PondRuntimeStatus,
  PondSettings,
} from "./protocol";

export const DEFAULT_SETTINGS: PondSettings = {
  relayPort: 19816,
  theme: "auto",
  groupColor: "green",
  autoCollapseGroup: true,
  idleMinutes: 10,
};

const KEYS = {
  SETTINGS: "pond_settings",
  CREDENTIALS: "pond_credentials",
  LOGS: "pond_activity_logs",
} as const;

export function hasChromeStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

const PREVIEW_MOCK_STATUS: PondRuntimeStatus = {
  connectionState: "connected",
  paired: true,
  browserId: "br-8f3c21a9",
  browserName: "Chrome 日常窗口",
  relayPort: 19816,
  tabs: [
    {
      tabId: 104,
      session: "pond-flow",
      title: "Google Flow - AI Creative Studio",
      url: "https://flow.google.com/project/aab440ad-afbd-4283-8f5e-bb72c929dfc2",
      adopted: false,
      handoffActive: false,
      lastUsedAt: Date.now() - 18_000,
    },
    {
      tabId: 118,
      session: "offerline-check",
      title: "OfferLine 求职进度台",
      url: "http://127.0.0.1:8080/board",
      adopted: true,
      handoffActive: false,
      lastUsedAt: Date.now() - 94_000,
    },
  ],
};

let previewSettings: PondSettings = { ...DEFAULT_SETTINGS };
let previewCreds: PairingCredentials | null = {
  browserId: "br-8f3c21a9",
  browserName: "Chrome 日常窗口",
  sharedSecret: "preview-only-placeholder",
};
let previewLogs: ActivityLogItem[] = [
  {
    id: "log-a",
    time: "17:18:42",
    action: "Google Flow 出图并保存",
    host: "flow.google.com",
    ok: true,
    durationMs: 4690,
  },
  {
    id: "log-b",
    time: "17:16:05",
    action: "提取交互元素结构",
    host: "flow.google.com",
    ok: true,
    durationMs: 18,
  },
  {
    id: "log-c",
    time: "17:04:19",
    action: "接管当前标签页",
    host: "127.0.0.1:8080",
    ok: true,
    durationMs: 34,
  },
];

export async function loadSettings(): Promise<PondSettings> {
  if (!hasChromeStorage()) return { ...previewSettings };
  const data = await chrome.storage.local.get(KEYS.SETTINGS);
  const stored = (data[KEYS.SETTINGS] ?? {}) as Partial<PondSettings>;
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(next: PondSettings): Promise<void> {
  if (!hasChromeStorage()) {
    previewSettings = { ...next };
    return;
  }
  await chrome.storage.local.set({ [KEYS.SETTINGS]: next });
}

export async function loadCredentials(): Promise<PairingCredentials | null> {
  if (!hasChromeStorage()) return previewCreds ? { ...previewCreds } : null;
  const data = await chrome.storage.local.get(KEYS.CREDENTIALS);
  return (data[KEYS.CREDENTIALS] as PairingCredentials | undefined) ?? null;
}

export async function saveCredentials(creds: PairingCredentials | null): Promise<void> {
  if (!hasChromeStorage()) {
    previewCreds = creds ? { ...creds } : null;
    return;
  }
  if (!creds) {
    await chrome.storage.local.remove(KEYS.CREDENTIALS);
  } else {
    await chrome.storage.local.set({ [KEYS.CREDENTIALS]: creds });
  }
}

export async function loadActivityLogs(): Promise<ActivityLogItem[]> {
  if (!hasChromeStorage()) return [...previewLogs];
  const data = await chrome.storage.local.get(KEYS.LOGS);
  return (data[KEYS.LOGS] as ActivityLogItem[] | undefined) ?? [];
}

export async function appendActivityLog(entry: ActivityLogItem): Promise<void> {
  if (!hasChromeStorage()) {
    previewLogs = [entry, ...previewLogs].slice(0, 50);
    return;
  }
  const list = await loadActivityLogs();
  const next = [entry, ...list].slice(0, 50);
  await chrome.storage.local.set({ [KEYS.LOGS]: next });
}

export async function clearActivityLogs(): Promise<void> {
  if (!hasChromeStorage()) {
    previewLogs = [];
    return;
  }
  await chrome.storage.local.set({ [KEYS.LOGS]: [] });
}

export async function sendRuntimeMessage<T>(payload: Record<string, unknown>): Promise<T> {
  if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
    return (await chrome.runtime.sendMessage(payload)) as T;
  }
  // Preview simulation path when opened directly outside extension context
  if (payload.type === "get_status") {
    return {
      ...PREVIEW_MOCK_STATUS,
      connectionState: previewCreds ? "connected" : "disconnected",
      paired: Boolean(previewCreds),
      relayPort: previewSettings.relayPort,
    } as T;
  }
  if (payload.type === "unpair") {
    previewCreds = null;
    return { ok: true } as T;
  }
  if (payload.type === "pair_with_code") {
    previewCreds = {
      browserId: "br-8f3c21a9",
      browserName: "Chrome 日常窗口",
      sharedSecret: "preview-only-placeholder",
    };
    return { ok: true } as T;
  }
  if (payload.type === "release_tab") {
    const tid = Number(payload.tabId);
    PREVIEW_MOCK_STATUS.tabs = PREVIEW_MOCK_STATUS.tabs.filter((t) => t.tabId !== tid);
    return { ok: true } as T;
  }
  return { ok: true } as T;
}
