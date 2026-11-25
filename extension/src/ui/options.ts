import {
  formatPairingCode,
  type ActivityLogItem,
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

const ACTION_LABELS: Record<string, string> = {
  tabs_list: "查询标签页列表",
  tabs_open: "新建会话标签页",
  tabs_close: "关闭托管标签页",
  tabs_adopt: "接管当前标签页",
  tabs_group_close: "清理会话标签组",
  navigate: "访问目标网页",
  back: "返回上一页",
  forward: "前进下一页",
  reload: "刷新当前页面",
  snapshot: "提取交互元素结构",
  read: "提取页面正文内容",
  click: "点击页面元素",
  fill: "填写输入内容",
  select: "选择下拉选项",
  upload: "上传本地文件",
  press: "触发键盘按键",
  hover: "悬停页面元素",
  scroll: "滚动页面视图",
  wait: "等待页面元素",
  eval: "读取页面状态",
  screenshot: "截取当前画面",
  capture_arm: "准备捕获文件下载",
  capture_read: "读取生成图像数据",
  handoff: "等待人工接管确认",
};

const COLOR_LABELS: Record<TabGroupColor, string> = {
  green: "墨绿",
  blue: "海蓝",
  grey: "石板灰",
};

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
let cachedLogs: ActivityLogItem[] = [];
let logFilter: "all" | "ok" | "err" = "all";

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
  pageTitle.textContent = TITLES[name] || "连接与配对";
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === name);
  });
  for (const key of Object.keys(TITLES)) {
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
  const label = COLOR_LABELS[color] || "墨绿";
  previewGroupNote.textContent = collapsed
    ? `${label}标签组，新建后台会话后默认收起`
    : `${label}标签组，保持展开以查看代理操作页面`;
}

function updateHeaderPill(status: PondRuntimeStatus): void {
  const labelEl = connPill.querySelector(".status-label") as HTMLElement;
  connPill.className = "status-pill";
  sideStatus.className = "side-status";

  if (status.connectionState === "connected") {
    connPill.classList.add("ok");
    labelEl.textContent = "已连接";
    sideStatus.classList.add("live");
    sideStatusText.textContent = "中继通道就绪";
  } else if (status.connectionState === "connecting") {
    connPill.classList.add("warn");
    labelEl.textContent = "连接中";
    sideStatusText.textContent = "正在握手连接";
  } else if (status.connectionState === "error") {
    connPill.classList.add("bad");
    labelEl.textContent = "未连通";
    sideStatusText.textContent = "未连通本地中继";
  } else {
    connPill.classList.add("muted");
    labelEl.textContent = status.paired ? "待重连" : "未配对";
    sideStatusText.textContent = status.paired ? "等待中继唤醒" : "等待输入配对码";
  }
  pillPortEl.textContent = String(status.relayPort);
}

function renderStatus(status: PondRuntimeStatus): void {
  updateHeaderPill(status);

  pairStateEl.textContent = status.paired ? status.browserName || "Chrome 日常窗口" : "未配对";
  portValEl.textContent = `127.0.0.1:${status.relayPort}`;
  btnUnpair.classList.toggle("hidden", !status.paired);

  const total = status.tabs.length;
  const adoptedCount = status.tabs.filter((t) => t.adopted).length;
  const autoCount = total - adoptedCount;
  navTabCount.textContent = String(total);
  sumTabsEl.textContent = `${total} 个`;
  statTabsTotal.textContent = String(total);
  statTabsAuto.textContent = String(autoCount);
  statTabsAdopted.textContent = String(adoptedCount);

  tabsList.innerHTML = "";
  if (total === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = "当前没有正在执行的标签页";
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
    title.textContent = tab.title || tab.url || "未命名标签页";
    const sub = document.createElement("div");
    sub.className = "row-sub";
    const tag = document.createElement("span");
    tag.className = tab.adopted ? "session-tag is-adopted" : "session-tag";
    tag.textContent = tab.adopted ? "已接管个人页" : tab.session;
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
    focusBtn.textContent = "切换查看";
    focusBtn.onclick = async () => {
      await sendRuntimeMessage({ type: "focus_tab", tabId: tab.tabId });
    };

    const releaseBtn = document.createElement("button");
    releaseBtn.type = "button";
    releaseBtn.className = "btn btn-secondary btn-sm";
    releaseBtn.textContent = tab.adopted ? "释放" : "关闭";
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
  return ACTION_LABELS[action] || action;
}

function formatDuration(ms?: number): string {
  if (ms === undefined || Number.isNaN(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function renderFilteredLogs(): void {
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
    empty.textContent = cachedLogs.length === 0 ? "暂无操作记录" : "当前筛选下没有记录";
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
    pill.innerHTML = `<span class="status-dot" aria-hidden="true"></span><span class="status-label">${item.ok ? "完成" : "失败"}</span>`;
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
  sumLogsEl.textContent = `${cachedLogs.length} 条`;
  statLogsTotal.textContent = String(cachedLogs.length);
  statLogsOk.textContent = String(okCount);
  statLogsErr.textContent = String(errCount);
  renderFilteredLogs();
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
    const text = btn.dataset.copy || "";
    try {
      await navigator.clipboard.writeText(text);
      const origHtml = btn.innerHTML;
      btn.classList.add("is-copied");
      btn.innerHTML = `${CHECK_SVG}<span>已复制</span>`;
      showToast("已复制到剪贴板");
      setTimeout(() => {
        btn.classList.remove("is-copied");
        btn.innerHTML = origHtml;
      }, 1500);
    } catch {
      showToast("复制失败，请手动选中复制", true);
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

let optUnpairArmed = false;
let optUnpairTimer: ReturnType<typeof setTimeout> | undefined;

function resetOptUnpairArm(): void {
  optUnpairArmed = false;
  clearTimeout(optUnpairTimer);
  btnUnpair.classList.remove("is-arming");
  btnUnpair.textContent = "解除配对";
}

btnUnpair.addEventListener("click", async () => {
  if (!optUnpairArmed) {
    optUnpairArmed = true;
    btnUnpair.classList.add("is-arming");
    btnUnpair.textContent = "确认解除？";
    clearTimeout(optUnpairTimer);
    optUnpairTimer = setTimeout(resetOptUnpairArm, 3000);
    return;
  }
  resetOptUnpairArm();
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
  positionNavPill();
}

window.addEventListener("resize", positionNavPill);
void boot();
