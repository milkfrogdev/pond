import { formatPairingCode, type PondRuntimeStatus } from "../shared/protocol";
import { loadSettings, saveSettings, sendRuntimeMessage } from "../shared/storage";
import { applyTheme, resolveEffectiveTheme } from "../shared/theme";
import { initTooltips, showToast } from "./tooltip";

const pillEl = document.getElementById("conn-pill") as HTMLSpanElement;
const cardUnpaired = document.getElementById("card-unpaired") as HTMLElement;
const cardPaired = document.getElementById("card-paired") as HTMLElement;
const formPair = document.getElementById("form-pair") as HTMLFormElement;
const inputCode = document.getElementById("input-pair-code") as HTMLInputElement;
const valBrowserName = document.getElementById("val-browser-name") as HTMLElement;
const valPort = document.getElementById("val-port") as HTMLElement;
const tabCountEl = document.getElementById("tab-count") as HTMLElement;
const tabsListEl = document.getElementById("tabs-list") as HTMLElement;
const btnTheme = document.getElementById("btn-theme") as HTMLButtonElement;
const themeIconSlot = document.getElementById("popup-theme-icon") as HTMLElement;
const btnOptions = document.getElementById("btn-options") as HTMLButtonElement;
const btnReconnect = document.getElementById("btn-reconnect") as HTMLButtonElement;
const btnAdopt = document.getElementById("btn-adopt") as HTMLButtonElement;
const btnUnpair = document.getElementById("btn-unpair") as HTMLButtonElement;
const btnCopyPair = document.getElementById("btn-copy-pair") as HTMLButtonElement | null;

const SUN_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const MOON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const TAB_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>`;
const CHECK_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

let unpairArmTimer: ReturnType<typeof setTimeout> | undefined;
let unpairArmed = false;

function resetUnpairArm(): void {
  unpairArmed = false;
  clearTimeout(unpairArmTimer);
  btnUnpair.classList.remove("is-arming");
  btnUnpair.textContent = "解除配对";
}

function syncThemeIcon(effective: "light" | "dark"): void {
  const isDark = effective === "dark";
  themeIconSlot.innerHTML = isDark ? SUN_SVG : MOON_SVG;
  themeIconSlot.classList.remove("theme-icon-swap");
  void themeIconSlot.offsetWidth;
  themeIconSlot.classList.add("theme-icon-swap");
  btnTheme.dataset.tip = isDark ? "切换到浅色外观" : "切换到深色外观";
}

function updatePill(status: PondRuntimeStatus): void {
  const labelEl = pillEl.querySelector(".status-label") as HTMLElement;
  pillEl.className = "status-pill";
  if (status.connectionState === "connected") {
    pillEl.classList.add("ok");
    labelEl.textContent = "已连接";
  } else if (status.connectionState === "connecting") {
    pillEl.classList.add("warn");
    labelEl.textContent = "连接中";
  } else if (status.connectionState === "error") {
    pillEl.classList.add("bad");
    labelEl.textContent = "未连通";
  } else {
    pillEl.classList.add("muted");
    labelEl.textContent = status.paired ? "待重连" : "未配对";
  }
}

function renderStatus(status: PondRuntimeStatus): void {
  updatePill(status);

  cardUnpaired.classList.toggle("hidden", status.paired);
  cardPaired.classList.toggle("hidden", !status.paired);
  valBrowserName.textContent = status.browserName || "Google Chrome";
  valPort.textContent = String(status.relayPort);

  tabCountEl.textContent = String(status.tabs.length);
  tabCountEl.classList.toggle("has-items", status.tabs.length > 0);
  tabsListEl.innerHTML = "";
  if (status.tabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-line";
    empty.textContent = "当前没有正在执行的标签页";
    tabsListEl.appendChild(empty);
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
    main.className = "row-main clickable";
    main.dataset.tip = "点击切换到该标签页";
    main.onclick = async () => {
      await sendRuntimeMessage({ type: "focus_tab", tabId: tab.tabId });
    };

    const title = document.createElement("div");
    title.className = "row-title";
    title.textContent = tab.title || tab.url || "未命名标签页";

    const sub = document.createElement("div");
    sub.className = "row-sub";
    let host = "本地会话";
    try {
      host = new URL(tab.url).host || host;
    } catch {
      // keep fallback
    }
    const hostSpan = document.createElement("span");
    hostSpan.className = "row-host";
    hostSpan.textContent = host;
    const tagSpan = document.createElement("span");
    tagSpan.className = tab.adopted ? "session-tag is-adopted" : "session-tag";
    tagSpan.textContent = tab.adopted ? "已接管" : tab.session;
    sub.append(hostSpan, tagSpan);
    main.append(title, sub);

    const releaseBtn = document.createElement("button");
    releaseBtn.type = "button";
    releaseBtn.className = "btn btn-secondary btn-sm";
    releaseBtn.textContent = tab.adopted ? "释放" : "关闭";
    releaseBtn.onclick = async () => {
      try {
        await sendRuntimeMessage({ type: "release_tab", tabId: tab.tabId, close: !tab.adopted });
        await refresh();
      } catch (err) {
        showToast(err instanceof Error ? err.message : "操作失败", true);
      }
    };

    row.append(ico, main, releaseBtn);
    tabsListEl.appendChild(row);
  }
}

async function refresh(): Promise<void> {
  const status = await sendRuntimeMessage<PondRuntimeStatus>({ type: "get_status" });
  renderStatus(status);
}

inputCode.addEventListener("input", () => {
  const formatted = formatPairingCode(inputCode.value);
  if (inputCode.value !== formatted) {
    inputCode.value = formatted;
  }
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
  await refresh();
});

btnTheme.addEventListener("click", async () => {
  const s = await loadSettings();
  const current = resolveEffectiveTheme(s.theme);
  const nextTheme = current === "dark" ? "light" : "dark";
  await saveSettings({ ...s, theme: nextTheme });
  const effective = applyTheme(nextTheme);
  syncThemeIcon(effective);
});

btnOptions.addEventListener("click", () => {
  if (typeof chrome !== "undefined" && chrome.runtime?.openOptionsPage) {
    void chrome.runtime.openOptionsPage();
  } else {
    window.open("options.html", "_blank");
  }
});

btnReconnect.addEventListener("click", async () => {
  await sendRuntimeMessage({ type: "reconnect" });
  showToast("已发起重连");
  await refresh();
});

btnAdopt.addEventListener("click", async () => {
  const res = await sendRuntimeMessage<{ ok: boolean; error?: string }>({ type: "adopt_active_tab" });
  if (!res.ok) {
    showToast(res.error || "接管失败", true);
    return;
  }
  showToast("已接管当前标签页");
  await refresh();
});

btnCopyPair?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText("pond pair");
    const orig = btnCopyPair.innerHTML;
    btnCopyPair.classList.add("is-copied");
    btnCopyPair.innerHTML = `${CHECK_SVG}<span>已复制</span>`;
    showToast("已复制配对命令");
    setTimeout(() => {
      btnCopyPair.classList.remove("is-copied");
      btnCopyPair.innerHTML = orig;
    }, 1500);
  } catch {
    showToast("复制失败，请手动输入 pond pair", true);
  }
});

btnUnpair.addEventListener("click", async () => {
  if (!unpairArmed) {
    unpairArmed = true;
    btnUnpair.classList.add("is-arming");
    btnUnpair.textContent = "确认解除？";
    clearTimeout(unpairArmTimer);
    unpairArmTimer = setTimeout(resetUnpairArm, 3000);
    return;
  }
  resetUnpairArm();
  await sendRuntimeMessage({ type: "unpair" });
  showToast("已解除配对");
  await refresh();
});

async function boot(): Promise<void> {
  initTooltips();
  const s = await loadSettings();
  const effective = applyTheme(s.theme);
  syncThemeIcon(effective);
  await refresh();
  const timer = setInterval(() => {
    void refresh();
  }, 2000);
  window.addEventListener("unload", () => clearInterval(timer));
}

void boot();
