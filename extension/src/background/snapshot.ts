export interface SnapshotElementInfo {
  ref: string;
  tag: string;
  role: string;
  label: string;
  disabled: boolean;
}

export interface SnapshotResult {
  url: string;
  title: string;
  lines: string[];
  elements: SnapshotElementInfo[];
}

export function collectSnapshotInPage(maxElements = 120): SnapshotResult {
  const g = window as unknown as { __pondRefs?: Map<string, Element> };
  const refMap = new Map<string, Element>();
  g.__pondRefs = refMap;

  const isVisible = (el: Element): boolean => {
    const htmlEl = el as HTMLElement;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = htmlEl.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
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
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[contenteditable="true"]',
  ].join(", ");

  const elements: SnapshotElementInfo[] = [];
  const lines: string[] = [];
  let idx = 1;

  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= maxElements) break;
    if (!isVisible(el)) continue;

    const tag = el.tagName.toLowerCase();
    const inputType = (el.getAttribute("type") || "").toLowerCase();
    const role = el.getAttribute("role") || tag;
    const isPassword =
      inputType === "password" ||
      (el.getAttribute("autocomplete") || "").toLowerCase().includes("one-time-code");

    const ariaLabel = (el.getAttribute("aria-label") || "").trim();
    const placeholder = (el.getAttribute("placeholder") || "").trim();
    const rawText = ((el as HTMLElement).innerText || el.textContent || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 80);

    let valueHint = "";
    if (tag === "input" || tag === "textarea") {
      const val = (el as HTMLInputElement).value || "";
      if (val) {
        valueHint = isPassword ? " [masked]" : ` value="${val.slice(0, 40)}"`;
      }
    }

    const label = ariaLabel || placeholder || rawText || inputType || tag;
    const disabled = Boolean(
      (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true",
    );
    const ref = `@e${idx++}`;
    refMap.set(ref, el);

    const disabledFlag = disabled ? " (disabled)" : "";
    lines.push(`${ref} ${role} "${label.replace(/"/g, '\\"')}"${valueHint}${disabledFlag}`);
    elements.push({ ref, tag, role, label, disabled });
  }

  return {
    url: window.location.href,
    title: document.title,
    lines,
    elements,
  };
}
