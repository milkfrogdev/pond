import {
  applyStaticI18n,
  formatGroupPreviewNote,
  formatLogCount,
  formatTabCount,
  getDict,
  resolveEffectiveLocale,
  type EffectiveLocale,
} from "../shared/i18n";
import {
  formatPairingCode,
  normalizePairingCode,
  type ActivityLogItem,
  type IdleRecycleMinutes,
  type LocalePreference,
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

const TAB_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>`;
const CHECK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

const pageTitle = document.getElementById("page-title") as HTMLElement;
const connPill = document.getElementById("opt-conn-pill") as HTMLElement;
const pillPortEl = document.getElementById("opt-pill-port") as HTMLElement;
const sideStatus = document.getElementById("opt-side-status") as HTMLElement;
const sideStatusText = document.getElementById("opt-side-status-text") as HTMLElement;
const navList = document.getElementById("sidebar-nav") as HTMLElement;
const navPill = document.getElementById("nav-active-pill") as HTMLElement;
const navTabCount = document.getElementById("nav-tab-count") as HTMLElement;
const navLogCount = document.getElementById("nav-log-count") as HTMLElement;
const themeThumb = document.getElementById("theme-rail-thumb") as HTMLElement;

const pairStateEl = document.getElementById("opt-pair-state") as HTMLElement;
const portValEl = document.getElementById("opt-port-val") as HTMLElement;
const sumTabsEl = document.getElementById("opt-sum-tabs") as HTMLElement;
const sumLogsEl = document.getElementById("opt-sum-logs") as HTMLElement;
const extVersionEl = document.getElementById("opt-ext-version") as HTMLElement;
const formPair = document.getElementById("opt-form-pair") as HTMLFormElement;
const inputCode = document.getElementById("opt-input-code") as HTMLInputElement;
const btnUnpair = document.getElementById("opt-btn-unpair") as HTMLButtonElement;
const btnReconnect = document.getElementById("opt-btn-reconnect") as HTMLButtonElement;

const statTabsTotal = document.getElementById("stat-tabs-total") as HTMLElement;
const statTabsAuto = document.getElementById("stat-tabs-auto") as HTMLElement;
const statTabsAdopted = document.getElementById("stat-tabs-adopted") as HTMLElement;
const tabsList = document.getElementById("opt-tabs-list") as HTMLElement;
const btnRefreshTabs = document.getElementById("opt-btn-refresh-tabs") as HTMLButtonElement;

const logsList = document.getElementById("opt-logs-list") as HTMLElement;
const btnClearLogs = document.getElementById("opt-btn-clear-logs") as HTMLButtonElement;
const statLogsTotal = document.getElementById("stat-logs-total") as HTMLElement;
const statLogsOk = document.getElementById("stat-logs-ok") as HTMLElement;
const statLogsErr = document.getElementById("stat-logs-err") as HTMLElement;
const inputPort = document.getElementById("opt-input-port") as HTMLInputElement;
const btnSavePort = document.getElementById("opt-btn-save-port") as HTMLButtonElement;
const previewGroupChip = document.getElementById("preview-group-chip") as HTMLElement;
const previewTabItem = document.getElementById("preview-tab-item") as HTMLElement;
const previewCollapsedHint = document.getElementById("preview-collapsed-hint") as HTMLElement;
const previewGroupNote = document.getElementById("preview-group-note") as HTMLElement;

let currentSettings: PondSettings;
let activeLocale: EffectiveLocale = "zh";
let currentSection = "connection";
let cachedLogs: ActivityLogItem[] = [];
let lastStatus: PondRuntimeStatus | null = null;
let logFilter: "all" | "ok" | "err" = "all";

function sectionTitle(name: string): string {
  const d = getDict(activeLocale);
  const map: Record<string, string> = {
    connection: d.navConnection,
    tabs: d.navTabs,
    preferences: d.navPreferences,
    logs: d.navLogs,
  };
  return map[name] || d.navConnection;
}

function positionNavPill(): void {
  const active = navList.querySelector<HTMLButtonElement>(".nav-item.active");
  if (!active || active.offsetHeight === 0) {
    navPill.classList.remove("is-ready");
    return;
  }
  navPill.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
  navPill.style.height = `${active.offsetHeight}px`;
  navPill.classList.add("is-ready");
}

function switchSection(name: string): void {
  currentSection = name;
  pageTitle.textContent = sectionTitle(name);
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === name);
  });
  for (const key of ["connection", "tabs", "preferences", "logs"]) {
    const panel = document.getElementById(`panel-${key}`);
    if (panel) panel.classList.toggle("hidden", key !== name);
  }
  positionNavPill();
}

function syncSegGroup(containerId: string, activeVal: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.val === activeVal);
  });
}

function syncQuickTheme(): void {
  const order: ThemePreference[] = ["light", "dark", "auto"];
  const idx = Math.max(0, order.indexOf(currentSettings.theme));
  themeThumb.style.transform = `translate3d(${idx * 100}%, 0, 0)`;
  document.querySelectorAll<HTMLButtonElement>("[data-quick-theme]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.quickTheme === currentSettings.theme);
  });
}

function syncGroupPreview(): void {
  const color = currentSettings.groupColor;
  const collapsed = currentSettings.autoCollapseGroup;
  previewGroupChip.className = `preview-group-chip color-${color}`;
  previewTabItem.classList.toggle("hidden", collapsed);
  previewCollapsedHint.classList.toggle("hidden", !collapsed);
  previewGroupNote.textContent = formatGroupPreviewNote(activeLocale, color, collapsed);
}

function updateHeaderPill(status: PondRuntimeStatus): void {
  const d = getDict(activeLocale);
  const labelEl = connPill.querySelector(".status-label") as HTMLElement;
  connPill.className = "status-pill";
  sideStatus.className = "side-status";

  if (status.connectionState === "connected") {
    connPill.classList.add("ok");
    labelEl.textContent = d.statusConnected;
    sideStatus.classList.add("live");
    sideStatusText.textContent = d.sideReady;
  } else if (status.connectionState === "connecting") {
    connPill.classList.add("warn");
    labelEl.textContent = d.statusConnecting;
    sideStatusText.textContent = d.sideConnecting;
  } else if (status.connectionState === "error") {
    connPill.classList.add("bad");
    labelEl.textContent = d.statusError;
    sideStatusText.textContent = d.sideError;
  } else {
    connPill.classList.add("muted");
    labelEl.textContent = status.paired ? d.statusPending : d.statusUnpaired;
    sideStatusText.textContent = status.paired ? d.sidePending : d.sideUnpaired;
  }
  pillPortEl.textContent = String(status.relayPort);
}

function renderStatus(status: PondRuntimeStatus): void {
  lastStatus = status;
  const d = getDict(activeLocale);
  updateHeaderPill(status);

  pairStateEl.textContent = status.paired ? status.browserName || "Google Chrome" : d.statusUnpaired;
  portValEl.textContent = `127.0.0.1:${status.relayPort}`;
  btnUnpair.classList.toggle("hidden", !status.paired);

  const total = status.tabs.length;
  const adoptedCount = status.tabs.filter((t) => t.adopted).length;
  const autoCount = total - adoptedCount;
  navTabCount.textContent = String(total);
  sumTabsEl.textContent = formatTabCount(activeLocale, total);
  statTabsTotal.textContent = String(total);
  statTabsAuto.textContent = String(autoCount);
  statTabsAdopted.textContent = String(adoptedCount);

  tabsList.innerHTML = "";
  if (total === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = d.emptyTabs;
    tabsList.appendChild(empty);
    return;
  }

  for (const tab of status.tabs) {
    const row = document.createElement("div");
    row.className = "row-item";

    const ico = document.createElement("span");
    ico.className = "row-icon";
    ico.setAttribute("aria-hidden", "true");
    ico.innerHTML = TAB_SVG;

    const main = document.createElement("div");
    main.className = "row-main";
    const title = document.createElement("div");
    title.className = "row-title";
    title.textContent = tab.title || tab.url || d.untitledTab;
    const sub = document.createElement("div");
    sub.className = "row-sub";
    const tag = document.createElement("span");
    tag.className = tab.adopted ? "session-tag is-adopted" : "session-tag";
    tag.textContent = tab.adopted ? d.tagAdoptedLong : tab.session;
    const hostSpan = document.createElement("span");
    hostSpan.className = "row-host";
    hostSpan.textContent = tab.url;
    sub.append(tag, hostSpan);
    main.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "row-actions";

    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.className = "btn-subtle";
    focusBtn.textContent = d.btnFocus;
    focusBtn.onclick = async () => {
      await sendRuntimeMessage({ type: "focus_tab", tabId: tab.tabId });
    };

    const releaseBtn = document.createElement("button");
    releaseBtn.type = "button";
    releaseBtn.className = "btn btn-secondary btn-sm";
    releaseBtn.textContent = tab.adopted ? d.btnRelease : d.btnClose;
    releaseBtn.onclick = async () => {
      await sendRuntimeMessage({ type: "release_tab", tabId: tab.tabId, close: !tab.adopted });
      await refreshAll();
    };

    actions.append(focusBtn, releaseBtn);
    row.append(ico, main, actions);
    tabsList.appendChild(row);
  }
}

function formatActionName(action: string): string {
  return getDict(activeLocale).actions[action] || action;
}

function formatDuration(ms?: number): string {
  if (ms === undefined || Number.isNaN(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function renderFilteredLogs(): void {
  const d = getDict(activeLocale);
  const filtered =
    logFilter === "all"
      ? cachedLogs
      : logFilter === "ok"
        ? cachedLogs.filter((i) => i.ok)
        : cachedLogs.filter((i) => !i.ok);

  logsList.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = cachedLogs.length === 0 ? d.emptyLogs : d.emptyLogsFiltered;
    logsList.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "row-item";
    const main = document.createElement("div");
    main.className = "row-main";

    const title = document.createElement("div");
    title.className = "row-title";
    title.textContent = formatActionName(item.action);

    const sub = document.createElement("div");
    sub.className = "row-sub";
    const timeEl = document.createElement("span");
    timeEl.className = "tabular mono-val";
    timeEl.textContent = item.time;
    const hostEl = document.createElement("span");
    hostEl.className = "row-host";
    hostEl.textContent = item.host;
    sub.append(timeEl, hostEl);
    if (!item.ok && item.detail) {
      const errEl = document.createElement("span");
      errEl.className = "row-host";
      errEl.textContent = item.detail;
      sub.append(errEl);
    }
    main.append(title, sub);

    const right = document.createElement("div");
    right.className = "row-actions";
    const durStr = formatDuration(item.durationMs);
    if (durStr) {
      const durEl = document.createElement("span");
      durEl.className = "duration-tag tabular";
      durEl.textContent = durStr;
      right.appendChild(durEl);
    }
    const pill = document.createElement("span");
    pill.className = item.ok ? "status-pill ok" : "status-pill bad";
    pill.innerHTML = `<span class="status-dot" aria-hidden="true"></span><span class="status-label">${item.ok ? d.logDone : d.logFail}</span>`;
    right.appendChild(pill);

    row.append(main, right);
    logsList.appendChild(row);
  }
}

async function renderLogs(): Promise<void> {
  cachedLogs = await loadActivityLogs();
  const okCount = cachedLogs.filter((i) => i.ok).length;
  const errCount = cachedLogs.length - okCount;
  navLogCount.textContent = String(cachedLogs.length);
  sumLogsEl.textContent = formatLogCount(activeLocale, cachedLogs.length);
  statLogsTotal.textContent = String(cachedLogs.length);
  statLogsOk.textContent = String(okCount);
  statLogsErr.textContent = String(errCount);
  renderFilteredLogs();
}

function applyLocaleUi(): void {
  activeLocale = resolveEffectiveLocale(currentSettings.locale);
  applyStaticI18n(activeLocale);
  const d = getDict(activeLocale);
  document.title = d.pageTitleOptions;
  navList.setAttribute("aria-label", d.navLabel);
  pageTitle.textContent = sectionTitle(currentSection);
  if (lastStatus) renderStatus(lastStatus);
  sumLogsEl.textContent = formatLogCount(activeLocale, cachedLogs.length);
  renderFilteredLogs();
  syncGroupPreview();
}

async function persistSettings(patch: Partial<PondSettings>): Promise<void> {
  currentSettings = { ...currentSettings, ...patch };
  await saveSettings(currentSettings);
  applyTheme(currentSettings.theme);
  applyLocaleUi();
  syncAllSettingsUi();
  await sendRuntimeMessage({ type: "settings_updated" });
  showToast(getDict(activeLocale).toastSaved);
}

function syncAllSettingsUi(): void {
  inputPort.value = String(currentSettings.relayPort);
  syncSegGroup("seg-theme", currentSettings.theme);
  syncSegGroup("seg-locale", currentSettings.locale);
  syncSegGroup("seg-group-color", currentSettings.groupColor);
  syncSegGroup("seg-collapse", String(currentSettings.autoCollapseGroup));
  syncSegGroup("seg-idle", String(currentSettings.idleMinutes));
  syncQuickTheme();
  syncGroupPreview();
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

document.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.jump) switchSection(btn.dataset.jump);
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
    const d = getDict(activeLocale);
    const text = btn.dataset.copy || "";
    try {
      await navigator.clipboard.writeText(text);
      const origHtml = btn.innerHTML;
      btn.classList.add("is-copied");
      btn.innerHTML = `${CHECK_SVG}<span>${d.btnCopied}</span>`;
      showToast(d.toastCopied);
      setTimeout(() => {
        btn.classList.remove("is-copied");
        btn.innerHTML = origHtml;
      }, 1500);
    } catch {
      showToast(d.toastCopyFail, true);
    }
  });
});

document.getElementById("logs-filter")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-log-filter]");
  if (!btn?.dataset.logFilter) return;
  logFilter = btn.dataset.logFilter as "all" | "ok" | "err";
  document.querySelectorAll<HTMLButtonElement>("[data-log-filter]").forEach((item) => {
    item.classList.toggle("active", item === btn);
  });
  renderFilteredLogs();
});

document.getElementById("seg-theme")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) void persistSettings({ theme: btn.dataset.val as ThemePreference });
});

document.getElementById("seg-locale")?.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (btn?.dataset.val) void persistSettings({ locale: btn.dataset.val as LocalePreference });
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
  const d = getDict(activeLocale);
  const port = Number(inputPort.value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    showToast(d.toastPortRange, true);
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
  const d = getDict(activeLocale);
  const clean = normalizePairingCode(inputCode.value);
  if (clean.length !== 8) {
    showToast(d.toastEnterCode, true);
    return;
  }
  const code = formatPairingCode(clean);
  inputCode.value = code;
  const res = await sendRuntimeMessage<{ ok: boolean; error?: string }>({
    type: "pair_with_code",
    code,
  });
  if (!res.ok) {
    showToast(res.error || d.toastPairFail, true);
    await refreshAll();
    return;
  }
  inputCode.value = "";
  showToast(d.toastPairOk);
  await refreshAll();
});

let optUnpairArmed = false;
let optUnpairTimer: ReturnType<typeof setTimeout> | undefined;

function resetOptUnpairArm(): void {
  optUnpairArmed = false;
  clearTimeout(optUnpairTimer);
  btnUnpair.classList.remove("is-arming");
  btnUnpair.textContent = getDict(activeLocale).btnUnpair;
}

btnUnpair.addEventListener("click", async () => {
  const d = getDict(activeLocale);
  if (!optUnpairArmed) {
    optUnpairArmed = true;
    btnUnpair.classList.add("is-arming");
    btnUnpair.textContent = d.btnUnpairConfirm;
    clearTimeout(optUnpairTimer);
    optUnpairTimer = setTimeout(resetOptUnpairArm, 3000);
    return;
  }
  resetOptUnpairArm();
  await sendRuntimeMessage({ type: "unpair" });
  showToast(d.toastUnpaired);
  await refreshAll();
});

btnReconnect.addEventListener("click", async () => {
  await sendRuntimeMessage({ type: "reconnect" });
  showToast(getDict(activeLocale).toastReconnecting);
  await refreshAll();
});

btnRefreshTabs.addEventListener("click", () => {
  void refreshAll();
});

btnClearLogs.addEventListener("click", async () => {
  await clearActivityLogs();
  await renderLogs();
  showToast(getDict(activeLocale).toastCleared);
});

async function boot(): Promise<void> {
  initTooltips();
  if (extVersionEl) {
    const manifestVer =
      typeof chrome !== "undefined" && chrome.runtime?.getManifest?.().version;
    extVersionEl.textContent = manifestVer || "0.1.0";
  }
  currentSettings = await loadSettings();
  applyTheme(currentSettings.theme);
  applyLocaleUi();
  syncAllSettingsUi();
  await refreshAll();
  const initialTab = new URLSearchParams(window.location.search).get("section");
  if (initialTab && ["connection", "tabs", "preferences", "logs"].includes(initialTab)) {
    switchSection(initialTab);
  }
  positionNavPill();
}

window.addEventListener("resize", positionNavPill);
void boot();
