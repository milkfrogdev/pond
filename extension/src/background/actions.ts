import { DebuggerHub, isUrlAllowed } from "./debugger";
import { collectSnapshotInPage } from "./snapshot";

interface BoxResult {
  found: boolean;
  disabled?: boolean;
  obscured?: boolean;
  reason?: string;
  x?: number;
  y?: number;
  tag?: string;
  blankHref?: string;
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

// Self-contained async function executed in ISOLATED world via CDP Runtime.evaluate.
// Supports open Shadow DOM, same-origin nested iframes, stability check, and occlusion guard.
async function resolveStableTargetInPage(
  target: string,
  requireEnabled: boolean,
  shouldScroll: boolean,
  requireStability: boolean,
  checkOcclusion: boolean,
  timeoutMs: number,
): Promise<BoxResult> {
  const g = window as unknown as {
    __pondRefs?: Map<string, Element>;
    __pondRefUrl?: string;
  };

  const getFrameChainOffset = (el: Element): { dx: number; dy: number; topFrame: Element | null } => {
    let dx = 0;
    let dy = 0;
    let topFrame: Element | null = null;
    let curWin: Window | null = el.ownerDocument?.defaultView ?? null;
    let hops = 0;
    while (curWin && curWin !== window && hops < 8) {
      hops += 1;
      try {
        const frameEl = curWin.frameElement as HTMLElement | null;
        if (!frameEl) break;
        topFrame = frameEl;
        const fr = frameEl.getBoundingClientRect();
        const fs = (frameEl.ownerDocument?.defaultView || window).getComputedStyle(frameEl);
        dx += fr.left + (parseFloat(fs.borderLeftWidth) || 0);
        dy += fr.top + (parseFloat(fs.borderTopWidth) || 0);
        curWin = frameEl.ownerDocument?.defaultView ?? null;
      } catch {
        break;
      }
    }
    return { dx, dy, topFrame };
  };

  const getViewportBox = (el: Element) => {
    const r = el.getBoundingClientRect();
    const { dx, dy, topFrame } = getFrameChainOffset(el);
    return {
      left: r.left + dx,
      top: r.top + dy,
      right: r.right + dx,
      bottom: r.bottom + dy,
      width: r.width,
      height: r.height,
      localCx: r.left + r.width / 2,
      localCy: r.top + r.height / 2,
      cx: r.left + dx + r.width / 2,
      cy: r.top + dy + r.height / 2,
      topFrame,
    };
  };

  const queryDeep = (sel: string): Element[] => {
    const out: Element[] = [];
    const seen = new Set<Element>();
    const visited = new Set<Node>();
    const visit = (root: Document | ShadowRoot, depth: number): void => {
      if (depth > 8 || visited.has(root)) return;
      visited.add(root);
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
        if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
        if (el.tagName === "IFRAME") {
          try {
            const doc = (el as HTMLIFrameElement).contentDocument;
            if (doc) visit(doc, depth + 1);
          } catch {
            // cross-origin iframe
          }
        }
      }
    };
    visit(document, 0);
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
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return null;
    }
    const tag = el.tagName.toLowerCase();
    const inputType = tag === "input" ? (el.getAttribute("type") || "").toLowerCase() : "";
    const allowZeroOpacity =
      tag === "input" &&
      (inputType === "checkbox" || inputType === "radio" || inputType === "file") &&
      style.pointerEvents !== "none";
    if (!allowZeroOpacity && Number(style.opacity || "1") <= 0.05) {
      return null;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? el : null;
  };

  const describeElement = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : "";
    const cls =
      typeof el.className === "string" && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
        : "";
    return `${tag}${id}${cls}`;
  };

  const checkHitOccluded = (el: Element): string | null => {
    const box = getViewportBox(el);
    const rootNode = el.getRootNode() as Document | ShadowRoot;
    const hitInRoot =
      typeof rootNode.elementFromPoint === "function"
        ? rootNode.elementFromPoint(box.localCx, box.localCy)
        : null;

    const isAllowedLocal = (hit: Element | null): boolean => {
      if (!hit) return true;
      if (hit === el || el.contains(hit) || hit.contains(el)) return true;
      const labels = (el as HTMLInputElement).labels;
      if (labels) {
        for (const lbl of Array.from(labels)) {
          if (lbl === hit || lbl.contains(hit)) return true;
        }
      }
      const root = el.getRootNode() as ShadowRoot;
      if (root && root.host) {
        const host = root.host;
        if (hit === host || hit.contains(host)) return true;
      }
      return false;
    };

    if (!isAllowedLocal(hitInRoot)) {
      return describeElement(hitInRoot!);
    }

    if (box.topFrame) {
      const topHit = document.elementFromPoint(box.cx, box.cy);
      if (topHit && topHit !== box.topFrame && !box.topFrame.contains(topHit) && !topHit.contains(box.topFrame)) {
        return describeElement(topHit);
      }
    }
    return null;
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
    const box = getViewportBox(el);
    const vh = window.innerHeight || 900;
    const vw = window.innerWidth || 1440;
    const outside = box.bottom <= 4 || box.top >= vh - 4 || box.right <= 4 || box.left >= vw - 4;
    if (outside) {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      if (box.topFrame) {
        box.topFrame.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    }
  };

  const deadline = Date.now() + Math.max(0, timeoutMs);
  let lastReason = `Element not found or not visible: ${target}`;
  let centeredForOcclusion = false;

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

        let blocker = checkOcclusion ? checkHitOccluded(el) : null;
        if (blocker && shouldScroll && !centeredForOcclusion) {
          centeredForOcclusion = true;
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
          await new Promise((r) => setTimeout(r, 40));
          blocker = checkHitOccluded(el);
        }

        if (blocker) {
          lastReason = `Element '${target}' is obscured by ${blocker} (pass force=true to override)`;
        } else {
          const b1 = getViewportBox(el);
          const getBlankHref = (node: Element): string | undefined => {
            const anchor = node.closest("a[href]") as HTMLAnchorElement | null;
            if (!anchor || !anchor.target) return undefined;
            if (["_self", "_parent", "_top"].includes(anchor.target.toLowerCase())) return undefined;
            return /^https?:\/\//i.test(anchor.href || "") ? anchor.href : undefined;
          };
          if (!requireStability) {
            return {
              found: true,
              disabled,
              tag: el.tagName.toLowerCase(),
              x: b1.cx,
              y: b1.cy,
              blankHref: getBlankHref(el),
            };
          }

          await new Promise((r) => setTimeout(r, 55));
          if (matchVisible(el)) {
            const b2 = getViewportBox(el);
            if (Math.abs(b2.cx - b1.cx) <= 2 && Math.abs(b2.cy - b1.cy) <= 2) {
              const blockerAfter = checkOcclusion ? checkHitOccluded(el) : null;
              if (!blockerAfter) {
                return {
                  found: true,
                  disabled,
                  tag: el.tagName.toLowerCase(),
                  x: b2.cx,
                  y: b2.cy,
                  blankHref: getBlankHref(el),
                };
              }
              lastReason = `Element '${target}' is obscured by ${blockerAfter} (pass force=true to override)`;
            }
          }
        }
      }
    }

    if (Date.now() >= deadline) {
      return { found: false, obscured: lastReason.includes("obscured"), reason: lastReason };
    }
    await new Promise((r) => setTimeout(r, 90));
  }
}

function selectTargetContentsInPage(target: string): { focused: boolean; selectedAll: boolean; hasContent: boolean } {
  const g = window as unknown as { __pondRefs?: Map<string, Element> };
  const findDeep = (sel: string): Element | null => {
    const visited = new Set<Node>();
    const visit = (root: Document | ShadowRoot, depth: number): Element | null => {
      if (depth > 8 || visited.has(root)) return null;
      visited.add(root);
      try {
        const hit = root.querySelector(sel);
        if (hit) return hit;
      } catch {
        // ignore invalid selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const n = visit(el.shadowRoot, depth + 1);
          if (n) return n;
        }
        if (el.tagName === "IFRAME") {
          try {
            const doc = (el as HTMLIFrameElement).contentDocument;
            if (doc) {
              const n = visit(doc, depth + 1);
              if (n) return n;
            }
          } catch {
            // cross-origin
          }
        }
      }
      return null;
    };
    return visit(document, 0);
  };

  const el = target.startsWith("@e") ? (g.__pondRefs?.get(target) ?? null) : findDeep(target);
  if (!el || el.nodeType !== 1) {
    return { focused: false, selectedAll: false, hasContent: false };
  }
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.focus === "function") htmlEl.focus();
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea") {
    const inp = el as HTMLInputElement;
    const len = (inp.value || "").length;
    try {
      inp.select();
      return { focused: true, selectedAll: true, hasContent: len > 0 };
    } catch {
      return { focused: true, selectedAll: false, hasContent: len > 0 };
    }
  }
  if (htmlEl.isContentEditable) {
    const win = el.ownerDocument?.defaultView || window;
    const sel = win.getSelection();
    const range = (el.ownerDocument || document).createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return { focused: true, selectedAll: true, hasContent: (el.textContent || "").length > 0 };
  }
  return { focused: true, selectedAll: false, hasContent: false };
}

function selectOptionInPage(
  target: string,
  desired: string,
): { ok: boolean; value?: string; label?: string; reason?: string } {
  const g = window as unknown as { __pondRefs?: Map<string, Element> };
  const queryDeep = (sel: string): Element | null => {
    const visited = new Set<Node>();
    const visit = (root: Document | ShadowRoot, depth: number): Element | null => {
      if (depth > 8 || visited.has(root)) return null;
      visited.add(root);
      try {
        const hit = root.querySelector(sel);
        if (hit) return hit;
      } catch {
        // ignore invalid selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const nested = visit(el.shadowRoot, depth + 1);
          if (nested) return nested;
        }
        if (el.tagName === "IFRAME") {
          try {
            const doc = (el as HTMLIFrameElement).contentDocument;
            if (doc) {
              const nested = visit(doc, depth + 1);
              if (nested) return nested;
            }
          } catch {
            // cross-origin
          }
        }
      }
      return null;
    };
    return visit(document, 0);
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
    const visited = new Set<Node>();
    const visit = (root: Document | ShadowRoot, depth: number): Element | null => {
      if (depth > 8 || visited.has(root)) return null;
      visited.add(root);
      try {
        const hit = root.querySelector(sel);
        if (hit) return hit;
      } catch {
        // ignore invalid selector
      }
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const nested = visit(el.shadowRoot, depth + 1);
          if (nested) return nested;
        }
        if (el.tagName === "IFRAME") {
          try {
            const doc = (el as HTMLIFrameElement).contentDocument;
            if (doc) {
              const nested = visit(doc, depth + 1);
              if (nested) return nested;
            }
          } catch {
            // cross-origin
          }
        }
      }
      return null;
    };
    return visit(document, 0);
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
        filename: latest.download || "pond_download.bin",
        mimeType: blob?.type || "application/octet-stream",
        base64: btoa(binary),
      };
    }
    if (Date.now() >= deadline) return { ready: false };
    await new Promise((r) => setTimeout(r, 150));
  }
}

function showHandoffBannerInPage(
  titleText: string,
  message: string,
  buttonText: string,
): Promise<boolean> {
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
    title.textContent = titleText;
    title.style.cssText = "font-size:14px;font-weight:600;margin-bottom:6px;color:#0f172a;";

    const desc = document.createElement("div");
    desc.textContent = message;
    desc.style.cssText = "font-size:13px;line-height:1.5;color:#475569;margin-bottom:12px;";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = buttonText;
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
  checkOcclusion: boolean,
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
        [target, requireEnabled, shouldScroll, requireStability, checkOcclusion, remaining],
        "ISOLATED",
      );
      lastBox = box;
      return box;
    } catch {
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

function isZhLocale(hub: DebuggerHub): boolean {
  const pref = hub.getSettings().locale;
  if (pref === "zh") return true;
  if (pref === "en") return false;
  const uiLang =
    (typeof chrome !== "undefined" && chrome.i18n?.getUILanguage?.()) ||
    (typeof navigator !== "undefined" ? navigator.language : "en") ||
    "en";
  return uiLang.toLowerCase().startsWith("zh");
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
      let pondGroupCount = 0;
      if (typeof chrome !== "undefined" && chrome.tabGroups?.query) {
        try {
          const groups = await chrome.tabGroups.query({ title: "Pond" });
          pondGroupCount = groups.length;
        } catch {
          // ignore
        }
      }
      return { tabs: await hub.listManagedTabs(session), pondGroupCount };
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
      hub.invalidateTabFrameState(tabId);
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
      hub.invalidateTabFrameState(tabId);
      await hub.sendCdp(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
      await waitForTabReady(hub, tabId, "domcontentloaded", 20_000);
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || entry.url, title: info.title || "" };
    }
    case "reload": {
      const tabId = await resolveTabId(hub, params, false);
      hub.invalidateTabFrameState(tabId);
      await hub.sendCdp(tabId, "Page.reload", { ignoreCache: Boolean(params.force) });
      await waitForTabReady(hub, tabId, "domcontentloaded", 20_000);
      const info = await chrome.tabs.get(tabId);
      return { tabId, url: info.url || "", title: info.title || "" };
    }
    case "dialog": {
      const tabId = await resolveTabId(hub, params, false);
      if (typeof params.accept === "boolean") {
        hub.setNextDialogPolicy(tabId, {
          accept: params.accept,
          promptText: typeof params.prompt_text === "string" ? params.prompt_text : undefined,
        });
      }
      return {
        tabId,
        configured: typeof params.accept === "boolean",
        lastDialog: hub.getLastDialog(tabId),
      };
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
      const box = await resolveTargetAcrossNav(
        hub,
        tabId,
        target,
        !force,
        true,
        true,
        !force,
        timeoutMs,
      );
      if (!box.found || box.x === undefined || box.y === undefined || (box.disabled && !force)) {
        throw new Error(box.reason || `Cannot click target: ${target}`);
      }
      hub.clearOpenedChildren(tabId);
      const clickStartedAt = Date.now();
      const tabInfoBefore = await chrome.tabs.get(tabId).catch(() => null);
      const windowTabsBefore =
        tabInfoBefore?.windowId !== undefined
          ? await chrome.tabs.query({ windowId: tabInfoBefore.windowId }).catch(() => [])
          : [];
      const prevActiveTabId = windowTabsBefore.find((t) => t.active)?.id;
      const beforeTabIds = new Set(
        windowTabsBefore.map((t) => t.id).filter((id): id is number => id !== undefined),
      );

      let fallbackBlankHref: string | null = null;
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
        fallbackBlankHref = await hub.evalFn(
          tabId,
          (sel: string): string | null => {
            const g = window as unknown as { __pondRefs?: Map<string, Element> };
            const queryAllDeep = (css: string): Element[] => {
              const out: Element[] = [];
              const seen = new Set<Element>();
              const visit = (root: Document | ShadowRoot, depth: number): void => {
                if (depth > 8) return;
                try {
                  for (const hit of root.querySelectorAll(css)) {
                    if (!seen.has(hit)) {
                      seen.add(hit);
                      out.push(hit);
                    }
                  }
                } catch {
                  // ignore
                }
                for (const el of root.querySelectorAll("*")) {
                  if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
                  if (el.tagName === "IFRAME") {
                    try {
                      const doc = (el as HTMLIFrameElement).contentDocument;
                      if (doc) visit(doc, depth + 1);
                    } catch {
                      // cross-origin
                    }
                  }
                }
              };
              visit(document, 0);
              return out;
            };
            const resolveOne = (t: string): Element | null => {
              if (t.startsWith("@e")) return g.__pondRefs?.get(t) ?? null;
              const hasText = t.match(/^(.*):has-text\((["'])(.*?)\2\)$/);
              if (hasText) {
                const base = hasText[1].trim() || "*";
                const needle = hasText[3];
                for (const c of queryAllDeep(base)) {
                  const txt = ((c as HTMLElement).innerText || c.textContent || "").trim();
                  if (txt.includes(needle)) return c;
                }
                return null;
              }
              if (t.startsWith("text=")) {
                const needle = t.slice(5);
                for (const c of queryAllDeep("button, a, [role='button'], [role='menuitem'], span, div")) {
                  const txt = ((c as HTMLElement).innerText || c.textContent || "").trim();
                  if (txt === needle || txt.includes(needle)) return c;
                }
                return null;
              }
              return queryAllDeep(t)[0] ?? null;
            };
            const el = resolveOne(sel);
            if (!el || el.nodeType !== 1) return null;
            const htmlEl = el as HTMLElement;
            const anchor = el.closest("a[href]") as HTMLAnchorElement | null;
            const blankHref =
              anchor &&
              anchor.target &&
              !["_self", "_parent", "_top"].includes(anchor.target.toLowerCase()) &&
              anchor.href &&
              /^https?:\/\//i.test(anchor.href)
                ? anchor.href
                : null;
            let prevented = false;
            if (blankHref && anchor) {
              anchor.addEventListener(
                "click",
                (e) => {
                  if (e.defaultPrevented) prevented = true;
                },
                { once: true },
              );
            }
            if (typeof htmlEl.focus === "function") htmlEl.focus();
            if (typeof htmlEl.click === "function") htmlEl.click();
            return blankHref && !prevented ? blankHref : null;
          },
          [target],
          "ISOLATED",
          true,
        );
      }
      await new Promise((r) => setTimeout(r, 220));
      if (tabInfoBefore?.windowId !== undefined) {
        const afterTabs = await chrome.tabs
          .query({ windowId: tabInfoBefore.windowId })
          .catch(() => []);
        const parentSession = hub.getSessionForTab(tabId);
        for (const t of afterTabs) {
          if (t.id !== undefined && !beforeTabIds.has(t.id) && (t.openerTabId === tabId || t.openerTabId === undefined)) {
            hub.registerOpenedChild(tabId, t.id, t.windowId, parentSession);
          }
        }
      }
      let openedTabs = await hub.drainOpenedChildren(tabId);
      const effectiveBlankHref = fallbackBlankHref || box.blankHref || null;
      if (openedTabs.length === 0 && effectiveBlankHref && isUrlAllowed(effectiveBlankHref)) {
        const created = await chrome.tabs.create({
          url: effectiveBlankHref,
          active: false,
          openerTabId: tabId,
          windowId: tabInfoBefore?.windowId,
        });
        if (created.id !== undefined) {
          hub.registerOpenedChild(
            tabId,
            created.id,
            created.windowId ?? tabInfoBefore?.windowId,
            hub.getSessionForTab(tabId),
          );
          openedTabs = await hub.drainOpenedChildren(tabId);
        }
      }
      // If Chrome auto-activated a newly opened target=_blank child tab from a background agent tab,
      // silently restore the user's previous active tab and keep the Pond group collapsed.
      if (
        openedTabs.length > 0 &&
        prevActiveTabId !== undefined &&
        prevActiveTabId !== tabId
      ) {
        await chrome.tabs.update(prevActiveTabId, { active: true }).catch(() => {});
        if (
          hub.getSettings().autoCollapseGroup &&
          tabInfoBefore?.windowId !== undefined &&
          chrome.tabGroups?.query
        ) {
          const groups = await chrome.tabGroups
            .query({ windowId: tabInfoBefore.windowId, title: "Pond" })
            .catch(() => []);
          for (const g of groups) {
            await chrome.tabGroups.update(g.id, { collapsed: true }).catch(() => {});
          }
        }
      }
      const lastDialog = hub.getLastDialog(tabId);
      return {
        clicked: target,
        x: Math.round(box.x),
        y: Math.round(box.y),
        ...(openedTabs.length > 0 ? { openedTabs } : {}),
        ...(lastDialog && lastDialog.timestamp >= clickStartedAt ? { dialog: lastDialog } : {}),
      };
    }
    case "fill": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const value = String(params.value ?? "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 10_000;
      const warmed = await hub.ensureCompositorWarmed(tabId);
      const box = await resolveTargetAcrossNav(
        hub,
        tabId,
        target,
        false,
        true,
        true,
        false,
        timeoutMs,
      );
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
      }
      const selState = await hub.evalFn(tabId, selectTargetContentsInPage, [target], "ISOLATED");
      if (!selState.selectedAll) {
        const selectAllMod =
          typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent)
            ? 4
            : 2;
        await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          modifiers: selectAllMod,
          windowsVirtualKeyCode: 65,
          key: "a",
          code: "KeyA",
        });
        await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
          type: "keyUp",
          modifiers: selectAllMod,
          windowsVirtualKeyCode: 65,
          key: "a",
          code: "KeyA",
        });
      }
      if (selState.hasContent || !selState.selectedAll) {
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
      }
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
        const visit = (root, d) => {
          if (d > 8) return null;
          try { const hit = root.querySelector(t); if (hit) return hit; } catch {}
          for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot) { const n = visit(el.shadowRoot, d + 1); if (n) return n; }
            if (el.tagName === "IFRAME") {
              try { if (el.contentDocument) { const n = visit(el.contentDocument, d + 1); if (n) return n; } } catch {}
            }
          }
          return null;
        };
        return visit(document, 0);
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
      const downType = combo.text ? "keyDown" : "rawKeyDown";
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: downType,
        modifiers: combo.modifiers,
        key: combo.key,
        code: combo.code,
        windowsVirtualKeyCode: combo.keyCode,
        nativeVirtualKeyCode: combo.keyCode,
        ...(combo.text ? { text: combo.text, unmodifiedText: combo.text } : {}),
      });
      await hub.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: combo.modifiers,
        key: combo.key,
        code: combo.code,
        windowsVirtualKeyCode: combo.keyCode,
        nativeVirtualKeyCode: combo.keyCode,
      });
      return { pressed: keyName };
    }
    case "hover": {
      const tabId = await resolveTabId(hub, params, false);
      const target = String(params.target || "");
      const timeoutMs = typeof params.timeout_ms === "number" ? params.timeout_ms : 5_000;
      await hub.ensureCompositorWarmed(tabId);
      const box = await resolveTargetAcrossNav(
        hub,
        tabId,
        target,
        false,
        true,
        true,
        false,
        timeoutMs,
      );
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
      const box = await resolveTargetAcrossNav(
        hub,
        tabId,
        target,
        false,
        false,
        false,
        false,
        timeoutMs,
      );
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
      const allowFocus = Boolean(params.allow_focus);
      const data = await hub.captureTabScreenshot(tabId, fullPage, allowFocus);
      return { base64: data };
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
      const zh = isZhLocale(hub);
      const message = String(
        params.message ||
          (zh
            ? "请在浏览器中完成人工确认后点击继续。"
            : "Complete the required action in this tab, then click Continue."),
      );
      const titleText = zh ? "Pond 等待你的操作" : "Pond needs your attention";
      const btnText = zh ? "我已完成，继续" : "I'm done, continue";
      const notifTitle = zh ? "Pond 需要人工接管" : "Pond handoff required";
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
            title: notifTitle,
            message,
          });
        } catch {
          // notifications permission optional
        }
        await hub.evalFn(tabId, showHandoffBannerInPage, [titleText, message, btnText], "ISOLATED");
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
