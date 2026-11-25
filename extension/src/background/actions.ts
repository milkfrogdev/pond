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

const KEY_MAP: Record<string, { code: string; keyCode: number; text?: string }> = {
  Escape: { code: "Escape", keyCode: 27 },
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Space: { code: "Space", keyCode: 32, text: " " },
};

function resolveTargetInPage(target: string, requireEnabled = false): BoxResult {
  const g = window as unknown as { __pondRefs?: Map<string, Element> };

  const matchVisible = (el: Element | null): Element | null => {
    if (!el) return null;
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

  const findByComplexSelector = (sel: string): Element | null => {
    const parts = splitSelectors(sel);
    for (const part of parts) {
      const hasTextMatch = part.match(/^(.*):has-text\((["'])(.*?)\2\)$/);
      if (hasTextMatch) {
        const baseSel = hasTextMatch[1].trim() || "*";
        const needle = hasTextMatch[3];
        for (const cand of document.querySelectorAll(baseSel)) {
          if (!matchVisible(cand)) continue;
          const txt = ((cand as HTMLElement).innerText || cand.textContent || "").trim();
          if (txt.includes(needle)) return cand;
        }
        continue;
      }
      if (part.startsWith("text=")) {
        const needle = part.slice(5);
        for (const cand of document.querySelectorAll("button, a, [role='button'], [role='menuitem'], span, div")) {
          if (!matchVisible(cand)) continue;
          const txt = ((cand as HTMLElement).innerText || cand.textContent || "").trim();
          if (txt === needle || txt.includes(needle)) return cand;
        }
        continue;
      }
      try {
        for (const cand of document.querySelectorAll(part)) {
          if (matchVisible(cand)) return cand;
        }
      } catch {
        // invalid CSS selector part; skip
      }
    }
    return null;
  };

  let el: Element | null = null;
  if (target.startsWith("@e")) {
    el = matchVisible(g.__pondRefs?.get(target) ?? null);
  } else {
    el = findByComplexSelector(target);
  }

  if (!el) {
    return { found: false, reason: `Element not found or not visible: ${target}` };
  }

  const disabled = Boolean(
    (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true",
  );
  if (requireEnabled && disabled) {
    return { found: true, disabled: true, reason: `Element is disabled: ${target}` };
  }

  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  return {
    found: true,
    disabled,
    tag: el.tagName.toLowerCase(),
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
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

async function readCapturedBlobInPage(): Promise<{
  ready: boolean;
  filename?: string;
  mimeType?: string;
  base64?: string;
}> {
  const w = window as unknown as {
    __pondCapture?: { anchors: Array<{ href: string; download: string }> };
    __pondBlobMap?: Map<string, Blob>;
  };
  const anchors = w.__pondCapture?.anchors;
  if (!anchors || anchors.length === 0) {
    return { ready: false };
  }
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

async function execInTab<T, A extends unknown[]>(
  tabId: number,
  func: (...args: A) => T,
  args: A,
  world: "ISOLATED" | "MAIN" = "ISOLATED",
): Promise<T> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world,
    func,
    args,
  });
  return results[0]?.result as T;
}

async function resolveStableTargetInTab(
  tabId: number,
  target: string,
  requireEnabled: boolean,
  timeoutMs: number,
): Promise<BoxResult> {
  const deadline = Date.now() + timeoutMs;
  let lastBox: BoxResult = { found: false };
  while (Date.now() < deadline) {
    try {
      const box = await execInTab(tabId, resolveTargetInPage, [target, requireEnabled]);
      lastBox = box;
      if (
        box.found &&
        (!requireEnabled || !box.disabled) &&
        box.x !== undefined &&
        box.y !== undefined
      ) {
        await new Promise((r) => setTimeout(r, 60));
        const next = await execInTab(tabId, resolveTargetInPage, [target, requireEnabled]);
        lastBox = next;
        if (
          next.found &&
          (!requireEnabled || !next.disabled) &&
          next.x !== undefined &&
          next.y !== undefined &&
          Math.abs(next.x - box.x) <= 2 &&
          Math.abs(next.y - box.y) <= 2
        ) {
          return next;
        }
      }
    } catch {
      // Retry while page or frame navigates
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return lastBox;
}

export async function dispatchAction(
  hub: DebuggerHub,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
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
      const explicitTab = typeof params.tab_id === "number" ? params.tab_id : undefined;
      const session = typeof params.session === "string" && params.session ? params.session : "default";
      const existingTab = explicitTab ?? hub.getTabIdForSession(session);
      const tabId = existingTab !== undefined ? await resolveTabId(hub, params, false) : await hub.ensureSessionTab(session, url);
      await hub.sendCdp(tabId, "Page.enable");
      if (existingTab !== undefined) {
        await hub.sendCdp(tabId, "Page.navigate", { url });
      }
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        try {
          const info = await chrome.tabs.get(tabId);
          if (info.url && !info.url.startsWith("about:blank")) {
            if (info.status === "complete") break;
            const evalRes = (await hub.sendCdp(tabId, "Runtime.evaluate", {
              expression: "document.readyState",
              returnByValue: true,
            })) as { result?: { value?: string } } | undefined;
            const ready = evalRes?.result?.value;
            if (ready === "interactive" || ready === "complete") break;
          }
        } catch {
          // Retry while tab leaves about:blank or navigates
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || url, title: info.title || "" };
    }
    case "snapshot": {
      const tabId = await resolveTabId(hub, params, true);
      const maxElements = typeof params.max_elements === "number" ? params.max_elements : 120;
      return await execInTab(tabId, collectSnapshotInPage, [maxElements]);
    }
    case "click": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 10_000;
      const force = Boolean(params.force);
      const box = await resolveStableTargetInTab(tabId, target, !force, timeoutMs);
      if (!box.found || box.x === undefined || box.y === undefined || (box.disabled && !force)) {
        throw new Error(box.reason || `Cannot click target: ${target}`);
      }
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
      return { clicked: target, x: Math.round(box.x), y: Math.round(box.y) };
    }
    case "fill": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const value = String(params.value ?? "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 10_000;
      const box = await resolveStableTargetInTab(tabId, target, false, timeoutMs);
      if (!box.found || box.x === undefined || box.y === undefined) {
        throw new Error(box.reason || `Cannot fill target: ${target}`);
      }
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
      // Select all existing text (Ctrl+A) and delete before inserting text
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
    case "press": {
      const tabId = await resolveTabId(hub, params, false);
      const keyName = String(params.key || "Enter");
      const meta = KEY_MAP[keyName] || {
        code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
        keyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
        text: keyName.length === 1 ? keyName : undefined,
      };
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: keyName,
        code: meta.code,
        windowsVirtualKeyCode: meta.keyCode,
        text: meta.text,
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: keyName,
        code: meta.code,
        windowsVirtualKeyCode: meta.keyCode,
      });
      return { pressed: keyName };
    }
    case "hover": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 5_000;
      const box = await resolveStableTargetInTab(tabId, target, false, timeoutMs);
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
      await execInTab(tabId, (y) => window.scrollBy(0, y), [dy]);
      return { scrolledY: dy };
    }
    case "wait": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 15_000;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const box = await execInTab(tabId, resolveTargetInPage, [target, false]);
          if (box.found) return { visible: true, target };
        } catch {
          // Retry while page or frame navigates
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${target}`);
    }
    case "eval": {
      const tabId = await resolveTabId(hub, params, false);
      const expr = String(params.value || "");
      const res = await hub.sendCdp<{
        result?: { value?: unknown };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(tabId, "Runtime.evaluate", {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text ||
            "Evaluation error",
        );
      }
      return { value: res.result?.value ?? null };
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
      await execInTab(tabId, armBlobCaptureInPage, [], "MAIN");
      return { armed: true };
    }
    case "capture_read": {
      const tabId = await resolveTabId(hub, params, false);
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 30_000;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const res = await execInTab(tabId, readCapturedBlobInPage, [], "MAIN");
          if (res?.ready) return res;
        } catch {
          // Retry while page or frame navigates
        }
        await new Promise((r) => setTimeout(r, 150));
      }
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
        await execInTab(tabId, showHandoffBannerInPage, [message], "ISOLATED");
        return { resumed: true };
      } finally {
        hub.setHandoffActive(tabId, false);
      }
    }
    default:
      throw new Error(`Unsupported command: ${method}`);
  }
}
