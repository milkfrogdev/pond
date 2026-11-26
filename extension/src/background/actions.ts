import { DebuggerHub, isUrlAllowed } from "./debugger";
import { collectSnapshotInPage } from "./snapshot";

interface BoxResult {
  found: boolean;
  disabled?: boolean;
  reason?: string;
  x?: number;
  y?: number;
  tag?: string;
}

const KEY_MAP: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};

function parseKeyCombo(combo: string): {
  key: string;
  code: string;
  keyCode: number;
  modifiers: number;
  text?: string;
} {
  const tokens = combo
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
  let modifiers = 0;
  let mainToken = "Enter";

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === "alt" || low === "option") {
      modifiers |= 1;
    } else if (low === "control" || low === "ctrl") {
      modifiers |= 2;
    } else if (low === "meta" || low === "cmd" || low === "command") {
      modifiers |= 4;
    } else if (low === "shift") {
      modifiers |= 8;
    } else {
      mainToken = tok;
    }
  }

  const mapped = KEY_MAP[mainToken];
  if (mapped) {
    return {
      ...mapped,
      modifiers,
      text: modifiers & (1 | 2 | 4) ? undefined : mapped.text,
    };
  }
  if (/^F([1-9]|1[0-2])$/i.test(mainToken)) {
    const num = Number(mainToken.slice(1));
    return {
      key: `F${num}`,
      code: `F${num}`,
      keyCode: 111 + num,
      modifiers,
    };
  }
  const ch = mainToken.length === 1 ? mainToken : "Enter";
  const upper = ch.toUpperCase();
  const isLetter = /^[A-Z]$/.test(upper);
  const isDigit = /^[0-9]$/.test(ch);
  const code = isLetter ? `Key${upper}` : isDigit ? `Digit${ch}` : ch;
  return {
    key: ch,
    code,
    keyCode: upper.charCodeAt(0),
    modifiers,
    text: modifiers & (1 | 2 | 4) ? undefined : ch,
  };
}

// Self-contained async function executed in ISOLATED world via CDP Runtime.evaluate
async function resolveStableTargetInPage(
  target: string,
  requireEnabled: boolean,
  shouldScroll: boolean,
  requireStability: boolean,
  timeoutMs: number,
): Promise<BoxResult> {
  const g = window as unknown as {
    __pondRefs?: Map<string, Element>;
    __pondRefUrl?: string;
  };

  const queryDeep = (sel: string): Element[] => {
    const out: Element[] = [];
    const seen = new Set<Element>();
    const visit = (root: Document | ShadowRoot): void => {
      try {
        for (const el of root.querySelectorAll(sel)) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
      } catch {
        // invalid CSS selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(document);
    return out;
  };

  const splitSelectors = (sel: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i < sel.length; i += 1) {
      const ch = sel[i];
      if (quote) {
        cur += ch;
        if (ch === "\\" && i + 1 < sel.length) {
          cur += sel[++i];
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === "(" || ch === "[") {
        depth += 1;
        cur += ch;
      } else if (ch === ")" || ch === "]") {
        depth = Math.max(0, depth - 1);
        cur += ch;
      } else if (ch === "," && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };

  const matchVisible = (el: Element | null): Element | null => {
    if (!el || !el.isConnected) return null;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity || "1") <= 0.05
    ) {
      return null;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? el : null;
  };

  const findOnce = (): { el: Element | null; reason?: string } => {
    if (target.startsWith("@e")) {
      const mapped = g.__pondRefs?.get(target) ?? null;
      if (!mapped || !mapped.isConnected) {
        if (g.__pondRefUrl && g.__pondRefUrl !== window.location.href) {
          return {
            el: null,
            reason: `Ref ${target} is stale after navigation; run snapshot again`,
          };
        }
        return {
          el: null,
          reason: `Ref ${target} not found or detached; run snapshot again`,
        };
      }
      const vis = matchVisible(mapped);
      return vis ? { el: vis } : { el: null, reason: `Ref ${target} is not visible` };
    }

    const parts = splitSelectors(target);
    for (const part of parts) {
      const hasTextMatch = part.match(/^(.*):has-text\((["'])(.*?)\2\)$/);
      if (hasTextMatch) {
        const baseSel = hasTextMatch[1].trim() || "*";
        const needle = hasTextMatch[3];
        for (const cand of queryDeep(baseSel)) {
          if (!matchVisible(cand)) continue;
          const txt = ((cand as HTMLElement).innerText || cand.textContent || "").trim();
          if (txt.includes(needle)) return { el: cand };
        }
        continue;
      }
      if (part.startsWith("text=")) {
        const needle = part.slice(5);
        for (const cand of queryDeep(
          "button, a, [role='button'], [role='menuitem'], [role='tab'], span, div",
        )) {
          if (!matchVisible(cand)) continue;
          const txt = ((cand as HTMLElement).innerText || cand.textContent || "").trim();
          if (txt === needle || txt.includes(needle)) return { el: cand };
        }
        continue;
      }
      for (const cand of queryDeep(part)) {
        if (matchVisible(cand)) return { el: cand };
      }
    }
    return { el: null, reason: `Element not found or not visible: ${target}` };
  };

  const scrollIfOffscreen = (el: Element): void => {
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 900;
    const vw = window.innerWidth || 1440;
    const outside = r.bottom <= 4 || r.top >= vh - 4 || r.right <= 4 || r.left >= vw - 4;
    if (outside) {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
  };

  const deadline = Date.now() + Math.max(0, timeoutMs);
  let lastReason = `Element not found or not visible: ${target}`;

  while (true) {
    const { el, reason } = findOnce();
    if (reason) lastReason = reason;

    if (el) {
      const disabled = Boolean(
        (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true",
      );
      if (requireEnabled && disabled) {
        lastReason = `Element is disabled: ${target}`;
      } else {
        if (shouldScroll) scrollIfOffscreen(el);
        const r1 = el.getBoundingClientRect();
        const x1 = r1.left + r1.width / 2;
        const y1 = r1.top + r1.height / 2;

        if (!requireStability) {
          return {
            found: true,
            disabled,
            tag: el.tagName.toLowerCase(),
            x: x1,
            y: y1,
          };
        }

        await new Promise((r) => setTimeout(r, 55));
        if (matchVisible(el)) {
          const r2 = el.getBoundingClientRect();
          const x2 = r2.left + r2.width / 2;
          const y2 = r2.top + r2.height / 2;
          if (Math.abs(x2 - x1) <= 2 && Math.abs(y2 - y1) <= 2) {
            return {
              found: true,
              disabled,
              tag: el.tagName.toLowerCase(),
              x: x2,
              y: y2,
            };
          }
        }
      }
    }

    if (Date.now() >= deadline) {
      return { found: false, reason: lastReason };
    }
    await new Promise((r) => setTimeout(r, 90));
  }
}

function selectOptionInPage(
  target: string,
  desired: string,
): { ok: boolean; value?: string; label?: string; reason?: string } {
  const g = window as unknown as { __pondRefs?: Map<string, Element> };
  const queryDeep = (sel: string): Element | null => {
    const visit = (root: Document | ShadowRoot): Element | null => {
      try {
        const hit = root.querySelector(sel);
        if (hit) return hit;
      } catch {
        // ignore invalid selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const nested = visit(el.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  const el = target.startsWith("@e") ? (g.__pondRefs?.get(target) ?? null) : queryDeep(target);
  if (!el || el.tagName.toLowerCase() !== "select") {
    return { ok: false, reason: `Select element not found: ${target}` };
  }
  const selEl = el as HTMLSelectElement;
  const opts = Array.from(selEl.options);
  const match =
    opts.find((o) => o.value === desired) ||
    opts.find((o) => (o.textContent || "").trim() === desired) ||
    opts.find((o) => (o.textContent || "").trim().toLowerCase().includes(desired.toLowerCase()));
  if (!match) {
    return {
      ok: false,
      reason: `Option '${desired}' not found in select (${opts.map((o) => o.value || o.textContent?.trim()).slice(0, 8).join(", ")})`,
    };
  }
  selEl.value = match.value;
  selEl.dispatchEvent(new Event("input", { bubbles: true }));
  selEl.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    ok: true,
    value: selEl.value,
    label: (match.textContent || "").trim(),
  };
}

function extractPageTextInPage(
  scope: string,
  maxChars: number,
): { url: string; title: string; text: string; length: number; truncated: boolean } {
  const queryDeep = (sel: string): Element | null => {
    const visit = (root: Document | ShadowRoot): Element | null => {
      try {
        const hit = root.querySelector(sel);
        if (hit) return hit;
      } catch {
        // ignore invalid selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const nested = visit(el.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  let container: Element | null = null;
  if (scope.trim()) {
    container = queryDeep(scope.trim());
  }
  if (!container) {
    const candidates = Array.from(
      document.querySelectorAll('article, main, [role="main"]'),
    );
    let best: Element | null = null;
    let bestLen = 0;
    for (const cand of candidates) {
      const len = ((cand as HTMLElement).innerText || "").trim().length;
      if (len > bestLen) {
        best = cand;
        bestLen = len;
      }
    }
    container = bestLen >= 40 ? best : document.body;
  }

  const raw = ((container as HTMLElement | null)?.innerText || container?.textContent || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const limit = Math.max(200, Math.min(maxChars || 8000, 40_000));
  const truncated = raw.length > limit;
  return {
    url: window.location.href,
    title: document.title,
    text: truncated ? raw.slice(0, limit) : raw,
    length: raw.length,
    truncated,
  };
}

function armBlobCaptureInPage(): boolean {
  const w = window as unknown as {
    __pondCapture?: { anchors: Array<{ href: string; download: string }>; blobs: number };
    __pondBlobMap?: Map<string, Blob>;
    __pondHookInstalled?: boolean;
  };
  w.__pondCapture = { anchors: [], blobs: 0 };
  w.__pondBlobMap = w.__pondBlobMap || new Map<string, Blob>();
  if (!w.__pondHookInstalled) {
    w.__pondHookInstalled = true;
    const origCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj: Blob | MediaSource): string {
      const url = origCreate(obj);
      if (obj instanceof Blob && w.__pondBlobMap) {
        w.__pondBlobMap.set(url, obj);
        if (w.__pondCapture) w.__pondCapture.blobs += 1;
      }
      return url;
    };
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement): void {
      if (w.__pondCapture && (this.download || (this.href && this.href.startsWith("blob:")))) {
        w.__pondCapture.anchors.push({ href: this.href, download: this.download });
        return;
      }
      origClick.apply(this);
    };
  }
  return true;
}

async function readCapturedBlobInPage(timeoutMs: number): Promise<{
  ready: boolean;
  filename?: string;
  mimeType?: string;
  base64?: string;
}> {
  const w = window as unknown as {
    __pondCapture?: { anchors: Array<{ href: string; download: string }> };
    __pondBlobMap?: Map<string, Blob>;
  };
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    const anchors = w.__pondCapture?.anchors;
    if (anchors && anchors.length > 0) {
      const latest = anchors[anchors.length - 1];
      const blob = w.__pondBlobMap?.get(latest.href);
      const buf = blob ? await blob.arrayBuffer() : await (await fetch(latest.href)).arrayBuffer();
      w.__pondBlobMap?.delete(latest.href);

      const bytes = new Uint8Array(buf);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      return {
        ready: true,
        filename: latest.download || "pond_download.jpg",
        mimeType: blob?.type || "image/jpeg",
        base64: btoa(binary),
      };
    }
    if (Date.now() >= deadline) return { ready: false };
    await new Promise((r) => setTimeout(r, 150));
  }
}

function showHandoffBannerInPage(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const existing = document.getElementById("pond-handoff-host");
    if (existing) existing.remove();

    const host = document.createElement("div");
    host.id = "pond-handoff-host";
    host.style.cssText =
      "position:fixed;top:16px;right:16px;z-index:2147483647;font-family:Inter,'PingFang SC','Microsoft YaHei',sans-serif;";
    const shadow = host.attachShadow({ mode: "open" });

    const card = document.createElement("div");
    card.style.cssText =
      "width:320px;background:#ffffff;color:#0f172a;border:1px solid #e4e7ec;border-radius:10px;padding:14px 16px;box-shadow:0 12px 30px -8px rgba(15,23,42,0.18);";

    const title = document.createElement("div");
    title.textContent = "Pond 等待你的操作";
    title.style.cssText = "font-size:14px;font-weight:600;margin-bottom:6px;color:#0f172a;";

    const desc = document.createElement("div");
    desc.textContent = message;
    desc.style.cssText = "font-size:13px;line-height:1.5;color:#475569;margin-bottom:12px;";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "我已完成，继续";
    btn.style.cssText =
      "width:100%;height:34px;border:none;border-radius:7px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:500;cursor:pointer;";
    btn.onclick = () => {
      host.remove();
      resolve(true);
    };

    card.append(title, desc, btn);
    shadow.appendChild(card);
    document.documentElement.appendChild(host);
  });
}

async function resolveTabId(
  hub: DebuggerHub,
  params: Record<string, unknown>,
  createIfMissing = true,
): Promise<number> {
  await hub.ensureHydrated();
  const explicitTab = typeof params.tab_id === "number" ? params.tab_id : undefined;
  if (explicitTab !== undefined) {
    await hub.attach(explicitTab);
    return explicitTab;
  }
  const session = typeof params.session === "string" && params.session ? params.session : "default";
  const existing = hub.getTabIdForSession(session);
  if (existing !== undefined) {
    await hub.attach(existing);
    return existing;
  }
  if (!createIfMissing) {
    throw new Error(`No active tab for session '${session}'`);
  }
  return hub.ensureSessionTab(session);
}

async function resolveTargetAcrossNav(
  hub: DebuggerHub,
  tabId: number,
  target: string,
  requireEnabled: boolean,
  shouldScroll: boolean,
  requireStability: boolean,
  timeoutMs: number,
): Promise<BoxResult> {
  const deadline = Date.now() + timeoutMs;
  let lastBox: BoxResult = { found: false };
  while (Date.now() < deadline) {
    const remaining = Math.max(200, deadline - Date.now());
    try {
      const box = await hub.evalFn(
        tabId,
        resolveStableTargetInPage,
        [target, requireEnabled, shouldScroll, requireStability, remaining],
        "ISOLATED",
      );
      lastBox = box;
      if (box.found) return box;
      return box;
    } catch {
      // Execution context destroyed mid-navigation; wait briefly and retry
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return lastBox;
}

async function waitForTabReady(
  hub: DebuggerHub,
  tabId: number,
  waitUntil: "load" | "domcontentloaded",
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await new Promise<void>((resolve) => {
    let done = false;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      resolve();
    };

    const checkNow = async () => {
      if (done) return;
      try {
        const info = await chrome.tabs.get(tabId);
        if (!info.url || info.url.startsWith("about:blank")) return;
        if (info.status === "complete") {
          finish();
          return;
        }
        if (waitUntil === "domcontentloaded") {
          const ready = await hub.evalExpr<string>(tabId, "document.readyState", "MAIN");
          if (ready === "interactive" || ready === "complete") {
            finish();
          }
        }
      } catch {
        // Ignore transient state during initial transition
      }
    };

    const onUpdated = (updatedId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      if (updatedId !== tabId) return;
      if (changeInfo.status === "complete") {
        void checkNow();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    pollTimer = setInterval(() => {
      void checkNow();
    }, 200);
    timeoutTimer = setTimeout(finish, Math.max(500, deadline - Date.now()));
    void checkNow();
  });
}

export async function dispatchAction(
  hub: DebuggerHub,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  await hub.ensureHydrated();
  switch (method) {
    case "tabs_list": {
      const session = typeof params.session === "string" ? params.session : undefined;
      return { tabs: await hub.listManagedTabs(session) };
    }
    case "tabs_open": {
      const session = typeof params.session === "string" && params.session ? params.session : "default";
      const url = typeof params.url === "string" ? params.url : "about:blank";
      if (!isUrlAllowed(url)) throw new Error(`Blocked URL scheme: ${url}`);
      const tabId = await hub.ensureSessionTab(session, url);
      return { tabId, session, url };
    }
    case "tabs_close": {
      const tabId = Number(params.tab_id);
      await hub.detachAndMaybeClose(tabId, false);
      return { closed: tabId };
    }
    case "tabs_adopt": {
      const tabId = Number(params.tab_id);
      const session = typeof params.session === "string" && params.session ? params.session : "default";
      return await hub.adoptTab(tabId, session);
    }
    case "tabs_group_close": {
      const session = typeof params.session === "string" && params.session ? params.session : "default";
      const count = await hub.closeSessionGroup(session);
      return { closedCount: count };
    }
    case "navigate": {
      const url = String(params.url || "");
      if (!url || !isUrlAllowed(url)) {
        throw new Error(`Invalid or blocked URL: ${url}`);
      }
      const waitUntil = params.wait_until === "load" ? "load" : "domcontentloaded";
      const explicitTab = typeof params.tab_id === "number" ? params.tab_id : undefined;
      const session = typeof params.session === "string" && params.session ? params.session : "default";
      const existingTab = explicitTab ?? hub.getTabIdForSession(session);
      const tabId =
        existingTab !== undefined
          ? await resolveTabId(hub, params, false)
          : await hub.ensureSessionTab(session, url);
      hub.invalidateIsolatedContext(tabId);
      if (existingTab !== undefined) {
        await hub.sendCdp(tabId, "Page.navigate", { url });
      }
      await waitForTabReady(hub, tabId, waitUntil, 30_000);
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || url, title: info.title || "" };
    }
    case "back":
    case "forward": {
      const tabId = await resolveTabId(hub, params, false);
      const hist = await hub.sendCdp<{
        currentIndex: number;
        entries: Array<{ id: number; url: string }>;
      }>(tabId, "Page.getNavigationHistory");
      const targetIdx = method === "back" ? hist.currentIndex - 1 : hist.currentIndex + 1;
      const entry = hist.entries?.[targetIdx];
      if (!entry) {
        throw new Error(`No ${method} history entry available`);
      }
      hub.invalidateIsolatedContext(tabId);
      await hub.sendCdp(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
      await waitForTabReady(hub, tabId, "domcontentloaded", 20_000);
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || entry.url, title: info.title || "" };
    }
    case "reload": {
      const tabId = await resolveTabId(hub, params, false);
      hub.invalidateIsolatedContext(tabId);
      await hub.sendCdp(tabId, "Page.reload", { ignoreCache: Boolean(params.force) });
      await waitForTabReady(hub, tabId, "domcontentloaded", 20_000);
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || "", title: info.title || "" };
    }
    case "snapshot": {
      const tabId = await resolveTabId(hub, params, true);
      const maxElements = typeof params.max_elements === "number" ? params.max_elements : 120;
      const viewportOnly = Boolean(params.viewport_only);
      const scope = typeof params.scope === "string" ? params.scope : "";
      return await hub.evalFn(
        tabId,
        collectSnapshotInPage,
        [{ maxElements, viewportOnly, scope }],
        "ISOLATED",
      );
    }
    case "read": {
      const tabId = await resolveTabId(hub, params, false);
      const scope = typeof params.scope === "string" ? params.scope : "";
      const maxChars = typeof params.max_chars === "number" ? params.max_chars : 8000;
      return await hub.evalFn(tabId, extractPageTextInPage, [scope, maxChars], "ISOLATED");
    }
    case "click": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 10_000;
      const force = Boolean(params.force);
      const warmed = await hub.ensureCompositorWarmed(tabId);
      const box = await resolveTargetAcrossNav(hub, tabId, target, !force, true, true, timeoutMs);
      if (!box.found || box.x === undefined || box.y === undefined || (box.disabled && !force)) {
        throw new Error(box.reason || `Cannot click target: ${target}`);
      }
      if (warmed) {
        await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: box.x,
          y: box.y,
          buttons: 0,
          pointerType: "mouse",
        });
        await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: box.x,
          y: box.y,
          button: "left",
          buttons: 1,
          clickCount: 1,
          pointerType: "mouse",
        });
        await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: box.x,
          y: box.y,
          button: "left",
          buttons: 0,
          clickCount: 1,
          pointerType: "mouse",
        });
      } else {
        await hub.evalFn(
          tabId,
          (sel: string) => {
            const g = window as unknown as { __pondRefs?: Map<string, Element> };
            const visit = (root: Document | ShadowRoot): Element | null => {
              try {
                const hit = root.querySelector(sel);
                if (hit) return hit;
              } catch {
                // ignore
              }
              for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) {
                  const n = visit(el.shadowRoot);
                  if (n) return n;
                }
              }
              return null;
            };
            const el = sel.startsWith("@e") ? (g.__pondRefs?.get(sel) ?? null) : visit(document);
            if (el instanceof HTMLElement) {
              el.focus();
              el.click();
            }
          },
          [target],
          "ISOLATED",
        );
      }
      return { clicked: target, x: Math.round(box.x), y: Math.round(box.y) };
    }
    case "fill": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const value = String(params.value ?? "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 10_000;
      const warmed = await hub.ensureCompositorWarmed(tabId);
      const box = await resolveTargetAcrossNav(hub, tabId, target, false, true, true, timeoutMs);
      if (!box.found || box.x === undefined || box.y === undefined) {
        throw new Error(box.reason || `Cannot fill target: ${target}`);
      }
      if (warmed) {
        await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: box.x,
          y: box.y,
          button: "left",
          buttons: 1,
          clickCount: 1,
          pointerType: "mouse",
        });
        await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: box.x,
          y: box.y,
          button: "left",
          buttons: 0,
          clickCount: 1,
          pointerType: "mouse",
        });
      } else {
        await hub.evalFn(
          tabId,
          (sel: string) => {
            const g = window as unknown as { __pondRefs?: Map<string, Element> };
            const visit = (root: Document | ShadowRoot): Element | null => {
              try {
                const hit = root.querySelector(sel);
                if (hit) return hit;
              } catch {
                // ignore
              }
              for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) {
                  const n = visit(el.shadowRoot);
                  if (n) return n;
                }
              }
              return null;
            };
            const el = sel.startsWith("@e") ? (g.__pondRefs?.get(sel) ?? null) : visit(document);
            if (el instanceof HTMLElement) {
              el.focus();
            }
          },
          [target],
          "ISOLATED",
        );
      }
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        modifiers: 2,
        windowsVirtualKeyCode: 65,
        key: "a",
        code: "KeyA",
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: 2,
        windowsVirtualKeyCode: 65,
        key: "a",
        code: "KeyA",
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        windowsVirtualKeyCode: 8,
        key: "Backspace",
        code: "Backspace",
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        windowsVirtualKeyCode: 8,
        key: "Backspace",
        code: "Backspace",
      });
      if (value.length > 0) {
        await hub.sendCdp(tabId, "Input.insertText", { text: value });
      }
      return { filled: target, length: value.length };
    }
    case "select": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const value = String(params.value ?? "");
      const res = await hub.evalFn(tabId, selectOptionInPage, [target, value], "ISOLATED");
      if (!res?.ok) {
        throw new Error(res?.reason || `Cannot select '${value}' on ${target}`);
      }
      return { selected: target, value: res.value, label: res.label };
    }
    case "upload": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "input[type=\"file\"]");
      const files = Array.isArray(params.files)
        ? params.files.map((f) => String(f))
        : typeof params.value === "string" && params.value
          ? [params.value]
          : [];
      if (files.length === 0) {
        throw new Error("upload requires at least one local file path in 'files'");
      }
      await hub.sendCdp(tabId, "DOM.enable");
      await hub.sendCdp(tabId, "DOM.getDocument", { depth: 0 });
      const locatorExpr = `(() => {
        const t = ${JSON.stringify(target)};
        if (t.startsWith("@e")) return (window.__pondRefs && window.__pondRefs.get(t)) || null;
        const visit = (root) => {
          try { const hit = root.querySelector(t); if (hit) return hit; } catch {}
          for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot) { const n = visit(el.shadowRoot); if (n) return n; }
          }
          return null;
        };
        return visit(document);
      })()`;
      const remote = await hub.evalExpr<{ objectId?: string }>(
        tabId,
        locatorExpr,
        "ISOLATED",
        false,
      );
      if (!remote?.objectId) {
        throw new Error(`File input not found: ${target}`);
      }
      const { nodeId } = await hub.sendCdp<{ nodeId: number }>(tabId, "DOM.requestNode", {
        objectId: remote.objectId,
      });
      await hub.sendCdp(tabId, "DOM.setFileInputFiles", { nodeId, files });
      return { uploaded: target, count: files.length };
    }
    case "press": {
      const tabId = await resolveTabId(hub, params, false);
      const keyName = String(params.key || "Enter");
      const combo = parseKeyCombo(keyName);
      await hub.ensureCompositorWarmed(tabId);
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        modifiers: combo.modifiers,
        key: combo.key,
        code: combo.code,
        windowsVirtualKeyCode: combo.keyCode,
        text: combo.text,
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: combo.modifiers,
        key: combo.key,
        code: combo.code,
        windowsVirtualKeyCode: combo.keyCode,
      });
      return { pressed: keyName };
    }
    case "hover": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 5_000;
      await hub.ensureCompositorWarmed(tabId);
      const box = await resolveTargetAcrossNav(hub, tabId, target, false, true, true, timeoutMs);
      if (!box.found || box.x === undefined || box.y === undefined) {
        throw new Error(box.reason || `Cannot hover target: ${target}`);
      }
      await hub.sendCdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: box.x,
        y: box.y,
        buttons: 0,
        pointerType: "mouse",
      });
      return { hovered: target };
    }
    case "scroll": {
      const tabId = await resolveTabId(hub, params, false);
      const dy = typeof params.value === "string" ? Number(params.value) || 500 : 500;
      await hub.evalFn(tabId, (y: number) => window.scrollBy(0, y), [dy], "ISOLATED");
      return { scrolledY: dy };
    }
    case "wait": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 15_000;
      const box = await resolveTargetAcrossNav(hub, tabId, target, false, false, false, timeoutMs);
      if (box.found) return { visible: true, target };
      throw new Error(box.reason || `Timed out after ${timeoutMs}ms waiting for ${target}`);
    }
    case "eval": {
      const tabId = await resolveTabId(hub, params, false);
      const expr = String(params.value || "");
      const world = params.world === "main" ? "MAIN" : "ISOLATED";
      const value = await hub.evalExpr(tabId, expr, world, true);
      return { value: value ?? null };
    }
    case "screenshot": {
      const tabId = await resolveTabId(hub, params, false);
      const fullPage = Boolean(params.full_page);
      const shot = await hub.sendCdp<{ data: string }>(tabId, "Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: fullPage,
      });
      return { base64: shot.data };
    }
    case "capture_arm": {
      const tabId = await resolveTabId(hub, params, false);
      await hub.evalFn(tabId, armBlobCaptureInPage, [], "MAIN");
      return { armed: true };
    }
    case "capture_read": {
      const tabId = await resolveTabId(hub, params, false);
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 30_000;
      const res = await hub.evalFn(tabId, readCapturedBlobInPage, [timeoutMs], "MAIN");
      if (res?.ready) return res;
      throw new Error(`Timed out after ${timeoutMs}ms waiting for Blob download capture`);
    }
    case "handoff": {
      const tabId = await resolveTabId(hub, params, false);
      const message = String(params.message || "请在浏览器中完成人工确认后点击继续。");
      hub.setHandoffActive(tabId, true);
      try {
        try {
          await chrome.tabs.update(tabId, { active: true });
        } catch {
          // best-effort focus
        }
        try {
          chrome.notifications.create(`pond-handoff-${tabId}`, {
            type: "basic",
            iconUrl: "icons/icon-128.png",
            title: "Pond 需要人工接管",
            message,
          });
        } catch {
          // notifications permission optional
        }
        await hub.evalFn(tabId, showHandoffBannerInPage, [message], "ISOLATED");
        return { resumed: true };
      } finally {
        hub.setHandoffActive(tabId, false);
      }
    }
    case "extension_reload": {
      setTimeout(() => chrome.runtime.reload(), 120);
      return { reloading: true };
    }
    default:
      throw new Error(`Unsupported command: ${method}`);
  }
}
