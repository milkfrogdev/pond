export interface SnapshotElementInfo {
  ref: string;
  tag: string;
  role: string;
  label: string;
  disabled: boolean;
  inFrame?: boolean;
}

export interface SnapshotOptions {
  maxElements?: number;
  viewportOnly?: boolean;
  scope?: string;
}

export interface SnapshotResult {
  url: string;
  title: string;
  lines: string[];
  elements: SnapshotElementInfo[];
  truncated?: boolean;
  totalVisible?: number;
}

export function collectSnapshotInPage(
  options: number | SnapshotOptions = 120,
): SnapshotResult {
  const opts: SnapshotOptions =
    typeof options === "number" ? { maxElements: options } : options || {};
  const maxElements = Math.max(1, Math.min(opts.maxElements ?? 120, 400));
  const viewportOnly = Boolean(opts.viewportOnly);
  const scope = (opts.scope || "").trim();

  const g = window as unknown as {
    __pondRefs?: Map<string, Element>;
    __pondRefUrl?: string;
  };
  const refMap = new Map<string, Element>();
  g.__pondRefs = refMap;
  g.__pondRefUrl = window.location.href;

  const getViewportRect = (el: Element): { left: number; top: number; right: number; bottom: number; width: number; height: number } => {
    const r = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    let curWin: Window | null = el.ownerDocument?.defaultView ?? null;
    let hops = 0;
    while (curWin && curWin !== window && hops < 8) {
      hops += 1;
      try {
        const frameEl = curWin.frameElement as HTMLElement | null;
        if (!frameEl) break;
        const fr = frameEl.getBoundingClientRect();
        const fs = (frameEl.ownerDocument?.defaultView || window).getComputedStyle(frameEl);
        dx += fr.left + (parseFloat(fs.borderLeftWidth) || 0);
        dy += fr.top + (parseFloat(fs.borderTopWidth) || 0);
        curWin = frameEl.ownerDocument?.defaultView ?? null;
      } catch {
        break;
      }
    }
    return {
      left: r.left + dx,
      top: r.top + dy,
      right: r.right + dx,
      bottom: r.bottom + dy,
      width: r.width,
      height: r.height,
    };
  };

  const isVisible = (el: Element): boolean => {
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
    const tag = el.tagName.toLowerCase();
    const inputType = tag === "input" ? (el.getAttribute("type") || "").toLowerCase() : "";
    const allowZeroOpacity =
      tag === "input" &&
      (inputType === "checkbox" || inputType === "radio" || inputType === "file") &&
      style.pointerEvents !== "none";
    if (!allowZeroOpacity && Number(style.opacity || "1") <= 0.02) {
      return false;
    }
    const rect = getViewportRect(el);
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (viewportOnly) {
      const vh = window.innerHeight || 900;
      const vw = window.innerWidth || 1440;
      if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
        return false;
      }
    }
    return true;
  };

  const queryDeep = (root: Document | ShadowRoot | Element, sel: string): Element[] => {
    const results: Element[] = [];
    const seen = new Set<Element>();
    const visitedDocs = new Set<Node>();
    const visit = (node: Document | ShadowRoot | Element, depth: number): void => {
      if (depth > 8 || visitedDocs.has(node)) return;
      visitedDocs.add(node);
      try {
        for (const match of node.querySelectorAll(sel)) {
          if (!seen.has(match)) {
            seen.add(match);
            results.push(match);
          }
        }
      } catch {
        // invalid selector on this root
      }
      for (const el of node.querySelectorAll("*")) {
        if (el.shadowRoot) {
          visit(el.shadowRoot, depth + 1);
        }
        if (el.tagName === "IFRAME") {
          try {
            const iframe = el as HTMLIFrameElement;
            const win = iframe.ownerDocument?.defaultView || window;
            const st = win.getComputedStyle(iframe);
            const r = iframe.getBoundingClientRect();
            if (
              st.display !== "none" &&
              st.visibility !== "hidden" &&
              r.width > 0 &&
              r.height > 0 &&
              iframe.contentDocument
            ) {
              visit(iframe.contentDocument, depth + 1);
            }
          } catch {
            // Cross-origin iframe; safely skip
          }
        }
      }
    };
    visit(root, 0);
    return results;
  };

  const resolveLabel = (el: Element, tag: string, inputType: string): string => {
    const ariaLabel = (el.getAttribute("aria-label") || "").trim();
    if (ariaLabel) return ariaLabel.replace(/\s+/g, " ").slice(0, 80);

    const labelledBy = (el.getAttribute("aria-labelledby") || "").trim();
    if (labelledBy) {
      const rootNode = el.getRootNode() as Document | ShadowRoot;
      const ownerDoc = el.ownerDocument || document;
      const parts: string[] = [];
      for (const id of labelledBy.split(/\s+/)) {
        const refEl =
          (rootNode && "getElementById" in rootNode
            ? rootNode.getElementById(id)
            : null) || ownerDoc.getElementById(id);
        const t = (refEl?.textContent || "").trim();
        if (t) parts.push(t);
      }
      if (parts.length > 0) return parts.join(" ").replace(/\s+/g, " ").slice(0, 80);
    }

    const placeholder = (el.getAttribute("placeholder") || "").trim();
    if (placeholder) return placeholder.replace(/\s+/g, " ").slice(0, 80);

    const rawText = ((el as HTMLElement).innerText || el.textContent || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 80);
    if (rawText) return rawText;

    const titleAttr = (el.getAttribute("title") || "").trim();
    if (titleAttr) return titleAttr.replace(/\s+/g, " ").slice(0, 80);

    const imgAlt = (el.querySelector("img[alt]")?.getAttribute("alt") || "").trim();
    if (imgAlt) return imgAlt.replace(/\s+/g, " ").slice(0, 80);

    const svgTitle = (el.querySelector("svg title")?.textContent || "").trim();
    if (svgTitle) return svgTitle.replace(/\s+/g, " ").slice(0, 80);

    if (tag === "a") {
      const href = (el.getAttribute("href") || "").trim();
      if (href && href !== "#" && !href.startsWith("javascript:")) {
        try {
          const baseHref = el.ownerDocument?.location?.href || window.location.href;
          const parsed = new URL(href, baseHref);
          const seg = parsed.pathname.split("/").filter(Boolean).pop();
          return seg ? `/${seg}` : parsed.host || href.slice(0, 40);
        } catch {
          return href.slice(0, 40);
        }
      }
    }

    const nameAttr = (el.getAttribute("name") || "").trim();
    if (nameAttr) return nameAttr;

    return inputType || tag;
  };

  const selector = [
    "button",
    "a[href]",
    "input",
    "textarea",
    "select",
    '[role="button"]',
    '[role="tab"]',
    '[role="radio"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[contenteditable="true"]',
  ].join(", ");

  let root: Document | Element = document;
  if (scope) {
    const scoped = queryDeep(document, scope)[0];
    if (scoped) root = scoped;
  }

  const allMatches = queryDeep(root, selector);
  const elements: SnapshotElementInfo[] = [];
  const lines: string[] = [];
  let idx = 1;
  let totalVisible = 0;

  for (const el of allMatches) {
    if (!isVisible(el)) continue;
    totalVisible += 1;
    if (elements.length >= maxElements) continue;

    const tag = el.tagName.toLowerCase();
    const inputType = (el.getAttribute("type") || "").toLowerCase();
    const role = el.getAttribute("role") || tag;
    const isPassword =
      inputType === "password" ||
      (el.getAttribute("autocomplete") || "").toLowerCase().includes("one-time-code");

    let valueHint = "";
    if (tag === "input" || tag === "textarea") {
      if (inputType === "checkbox" || inputType === "radio") {
        if ((el as HTMLInputElement).checked) valueHint = " [checked]";
      } else if (inputType === "file") {
        valueHint = " [file]";
      } else {
        const val = (el as HTMLInputElement).value || "";
        if (val) {
          valueHint = isPassword ? " [masked]" : ` value="${val.slice(0, 40)}"`;
        }
      }
    } else if (tag === "select") {
      const selEl = el as HTMLSelectElement;
      const curText = selEl.selectedOptions?.[0]?.textContent?.trim() || selEl.value || "";
      valueHint = ` value="${curText.slice(0, 32)}" (${selEl.options.length} options)`;
    }

    const inFrame = el.ownerDocument !== document;
    const label = resolveLabel(el, tag, inputType);
    const disabled = Boolean(
      (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true",
    );
    const ref = `@e${idx++}`;
    refMap.set(ref, el);

    const frameFlag = inFrame ? " [frame]" : "";
    const disabledFlag = disabled ? " (disabled)" : "";
    lines.push(`${ref} ${role} "${label.replace(/"/g, '\\"')}"${valueHint}${frameFlag}${disabledFlag}`);
    elements.push({ ref, tag, role, label, disabled, ...(inFrame ? { inFrame: true } : {}) });
  }

  return {
    url: window.location.href,
    title: document.title,
    lines,
    elements,
    truncated: totalVisible > elements.length,
    totalVisible,
  };
}
