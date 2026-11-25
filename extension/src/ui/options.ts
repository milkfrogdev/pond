import {
  formatPairingCode,
  type IdleRecycleMinutes,
  type PondRuntimeStatus,
  type PondSettings,
  type TabGroupColor,
  type ThemePreference,
} from "../shared/protocol";
import {
  clearActivityLogs,
  loadActivityLogs,
  loadSettings,
  saveSettings,
  sendRuntimeMessage,
} from "../shared/storage";
import { applyTheme } from "../shared/theme";
import { initTooltips, showToast } from "./tooltip";

const TITLES: Record<string, string> = {
  connection: "连接与配对",
  tabs: "托管标签页",
  preferences: "偏好设置",
  logs: "活动记录",
};

const pageTitle = document.getElementById("page-title") as HTMLElement;
const connPill = document.getElementById("opt-conn-pill") as HTMLElement;
const pairStateEl = document.getElementById("opt-pair-state") as HTMLElement;
const portValEl = document.getElementById("opt-port-val") as HTMLElement;
const formPair = document.getElementById("opt-form-pair") as HTMLFormElement;
const inputCode = document.getElementById("opt-input-code") as HTMLInputElement;
const btnUnpair = document.getElementById("opt-btn-unpair") as HTMLButtonElement;
const btnReconnect = document.getElementById("opt-btn-reconnect") as HTMLButtonElement;
const tabsList = document.getElementById("opt-tabs-list") as HTMLElement;
const btnRefreshTabs = document.getElementById("opt-btn-refresh-tabs") as HTMLButtonElement;
const logsList = document.getElementById("opt-logs-list") as HTMLElement;
const btnClearLogs = document.getElementById("opt-btn-clear-logs") as HTMLButtonElement;
const inputPort = document.getElementById("opt-input-port") as HTMLInputElement;
const btnSavePort = document.getElementById("opt-btn-save-port") as HTMLButtonElement;

let currentSettings: PondSettings;

function switchSection(name: string): void {
  pageTitle.textContent = TITLES[name] || "连接与配对";
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === name);
  });
  for (const key of Object.keys(TITLES)) {
    const panel = document.getElementById(`panel-${key}`);
    if (panel) panel.classList.toggle("hidden", key !== name);
  }
}

function syncSegGroup(containerId: string, activeVal: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.val === activeVal);
  });
}

function syncQuickTheme(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-quick-theme]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.quickTheme === currentSettings.theme);
  });
}

function renderStatus(status: PondRuntimeStatus): void {
  connPill.className = "status-pill";
  if (status.connectionState === "connected") {
    connPill.classList.add("ok");
    connPill.textContent = "已连接";
  } else if (status.connectionState === "connecting") {
    connPill.classList.add("warn");
    connPill.textContent = "连接中";
  } else if (status.connectionState === "error") {
    connPill.classList.add("bad");
    connPill.textContent = "未连通";
  } else {
    connPill.classList.add("muted");
    connPill.textContent = status.paired ? "待重连" : "未配对";
  }

  pairStateEl.textContent = status.paired
    ? `${status.browserName || "Chrome"}`
    : "未配对";
  portValEl.textContent = String(status.relayPort);
  btnUnpair.classList.toggle("hidden", !status.paired);

  tabsList.innerHTML = "";
  if (status.tabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = "当前没有正在执行的标签页";
    tabsList.appendChild(empty);
    return;
  }

  for (const tab of status.tabs) {
    const row = document.createElement("div");
    row.className = "row-item";

    const main = document.createElement("div");
    main.className = "row-main";
    const title = document.createElement("div");
    title.className = "row-title";
    title.textContent = tab.title || tab.url || "未命名标签页";
    const sub = document.createElement("div");
    sub.className = "row-sub";
    const s1 = document.createElement("span");
    s1.textContent = tab.adopted ? "已接管个人标签" : `会话 ${tab.session}`;
    const s2 = document.createElement("span");
    s2.textContent = tab.url;
    sub.append(s1, s2);
    main.append(title, sub);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-secondary btn-sm";
    btn.textContent = tab.adopted ? "释放" : "关闭";
    btn.onclick = async () => {
      await sendRuntimeMessage({ type: "release_tab", tabId: tab.tabId, close: !tab.adopted });
      await refreshAll();
    };
    row.append(main, btn);
    tabsList.appendChild(row);
  }
}

async function renderLogs(): Promise<void> {
  const logs = await loadActivityLogs();
  logsList.innerHTML = "";
  if (logs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = "暂无操作记录";
    logsList.appendChild(empty);
    return;
  }

  for (const item of logs) {
    const row = document.createElement("div");
    row.className = "row-item";
    const main = document.createElement("div");
    main.className = "row-main";

    const title = document.createElement("div");
    title.className = "row-title";
    title.textContent = item.action;

    const sub = document.createElement("div");
    sub.className = "row-sub";
    const timeEl = document.createElement("span");
    timeEl.className = "tabular";
    timeEl.textContent = item.time;
    const hostEl = document.createElement("span");
    hostEl.textContent = item.host;
    sub.append(timeEl, hostEl);
    main.append(title, sub);

    const pill = document.createElement("span");
    pill.className = item.ok ? "status-pill ok" : "status-pill bad";
    pill.textContent = item.ok ? "完成" : "失败";

    row.append(main, pill);
    logsList.appendChild(row);
  }
}

async function persistSettings(patch: Partial<PondSettings>): Promise<void> {
  currentSettings = { ...currentSettings, ...patch };
  await saveSettings(currentSettings);
  applyTheme(currentSettings.theme);
  syncAllSettingsUi();
  await sendRuntimeMessage({ type: "settings_updated" });
  showToast("设置已保存");
}

function syncAllSettingsUi(): void {
  inputPort.value = String(currentSettings.relayPort);
  syncSegGroup("seg-theme", currentSettings.theme);
  syncSegGroup("seg-group-color", currentSettings.groupColor);
  syncSegGroup("seg-collapse", String(currentSettings.autoCollapseGroup));
  syncSegGroup("seg-idle", String(currentSettings.idleMinutes));
  syncQuickTheme();
}

async function refreshAll(): Promise<void> {
  const status = await sendRuntimeMessage<PondRuntimeStatus>({ type: "get_status" });
  renderStatus(status);
  await renderLogs();
}

document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.nav) switchSection(btn.dataset.nav);
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-quick-theme]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const next = btn.dataset.quickTheme as ThemePreference;
    void persistSettings({ theme: next });
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const text = btn.dataset.copy || "";
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制到剪贴板");
    } catch {
      showToast("复制失败，请手动选中复制", true);
    }
  });
});

document.getElementById("seg-theme")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) void persistSettings({ theme: btn.dataset.val as ThemePreference });
});

document.getElementById("seg-group-color")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) void persistSettings({ groupColor: btn.dataset.val as TabGroupColor });
});

document.getElementById("seg-collapse")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) void persistSettings({ autoCollapseGroup: btn.dataset.val === "true" });
});

document.getElementById("seg-idle")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) {
    void persistSettings({ idleMinutes: Number(btn.dataset.val) as IdleRecycleMinutes });
  }
});

btnSavePort.addEventListener("click", () => {
  const port = Number(inputPort.value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    showToast("端口范围需在 1024 到 65535 之间", true);
    return;
  }
  void persistSettings({ relayPort: port });
});

inputCode.addEventListener("input", () => {
  const formatted = formatPairingCode(inputCode.value);
  if (inputCode.value !== formatted) inputCode.value = formatted;
});

formPair.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = inputCode.value.trim();
  if (code.length < 8) {
    showToast("请输入完整 8 位配对码", true);
    return;
  }
  const res = await sendRuntimeMessage<{ ok: boolean; error?: string }>({
    type: "pair_with_code",
    code,
  });
  if (!res.ok) {
    showToast(res.error || "配对失败", true);
    return;
  }
  inputCode.value = "";
  showToast("配对成功");
  await refreshAll();
});

btnUnpair.addEventListener("click", async () => {
  await sendRuntimeMessage({ type: "unpair" });
  showToast("已解除配对");
  await refreshAll();
});

btnReconnect.addEventListener("click", async () => {
  await sendRuntimeMessage({ type: "reconnect" });
  showToast("已触发重连");
  await refreshAll();
});

btnRefreshTabs.addEventListener("click", () => {
  void refreshAll();
});

btnClearLogs.addEventListener("click", async () => {
  await clearActivityLogs();
  await renderLogs();
  showToast("记录已清空");
});

async function boot(): Promise<void> {
  initTooltips();
  currentSettings = await loadSettings();
  applyTheme(currentSettings.theme);
  syncAllSettingsUi();
  await refreshAll();
}

void boot();
