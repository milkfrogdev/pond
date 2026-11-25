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
const btnOptions = document.getElementById("btn-options") as HTMLButtonElement;
const btnReconnect = document.getElementById("btn-reconnect") as HTMLButtonElement;
const btnAdopt = document.getElementById("btn-adopt") as HTMLButtonElement;
const btnUnpair = document.getElementById("btn-unpair") as HTMLButtonElement;

function renderStatus(status: PondRuntimeStatus): void {
  pillEl.className = "status-pill";
  if (status.connectionState === "connected") {
    pillEl.classList.add("ok");
    pillEl.textContent = "已连接";
  } else if (status.connectionState === "connecting") {
    pillEl.classList.add("warn");
    pillEl.textContent = "连接中";
  } else if (status.connectionState === "error") {
    pillEl.classList.add("bad");
    pillEl.textContent = "未连通";
  } else {
    pillEl.classList.add("muted");
    pillEl.textContent = status.paired ? "待重连" : "未配对";
  }

  cardUnpaired.classList.toggle("hidden", status.paired);
  cardPaired.classList.toggle("hidden", !status.paired);
  valBrowserName.textContent = status.browserName || "Google Chrome";
  valPort.textContent = String(status.relayPort);

  tabCountEl.textContent = String(status.tabs.length);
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

    const main = document.createElement("div");
    main.className = "row-main";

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
    hostSpan.textContent = host;
    const tagSpan = document.createElement("span");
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

    row.append(main, releaseBtn);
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
  applyTheme(nextTheme);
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

btnUnpair.addEventListener("click", async () => {
  await sendRuntimeMessage({ type: "unpair" });
  showToast("已解除配对");
  await refresh();
});

async function boot(): Promise<void> {
  initTooltips();
  const s = await loadSettings();
  applyTheme(s.theme);
  await refresh();
}

void boot();
