let tipEl: HTMLDivElement | null = null;
let showTimer: ReturnType<typeof setTimeout> | undefined;
let activeTarget: HTMLElement | null = null;

function ensureTooltipEl(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "pond-tooltip";
    tipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tipEl);
  }
  return tipEl;
}

function positionTooltip(target: HTMLElement): void {
  const el = ensureTooltipEl();
  const rect = target.getBoundingClientRect();
  const margin = 6;
  el.style.left = "0px";
  el.style.top = "0px";
  const tipRect = el.getBoundingClientRect();

  let top = rect.bottom + margin;
  if (top + tipRect.height > window.innerHeight - 6) {
    top = rect.top - tipRect.height - margin;
  }
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(6, top))}px`;
}

function hideTooltip(): void {
  clearTimeout(showTimer);
  activeTarget = null;
  if (tipEl) tipEl.classList.remove("visible");
}

export function initTooltips(): void {
  document.addEventListener("pointerover", (ev) => {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]");
    if (!target) return;
    const text = target.dataset.tip?.trim();
    if (!text) return;
    const immediate = Boolean(activeTarget);
    activeTarget = target;
    clearTimeout(showTimer);
    showTimer = setTimeout(
      () => {
        if (activeTarget !== target) return;
        const el = ensureTooltipEl();
        el.textContent = text;
        positionTooltip(target);
        el.classList.add("visible");
      },
      immediate ? 0 : 180,
    );
  });

  document.addEventListener("pointerout", (ev) => {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]");
    if (target && target === activeTarget) {
      hideTooltip();
    }
  });

  document.addEventListener("pointerdown", hideTooltip);
  window.addEventListener("scroll", hideTooltip, true);
  window.addEventListener("blur", hideTooltip);
}

export function showToast(message: string, isError = false): void {
  let slot = document.getElementById("pond-toast-slot");
  if (!slot) {
    slot = document.createElement("div");
    slot.id = "pond-toast-slot";
    slot.className = "toast-slot";
    document.body.appendChild(slot);
  }
  slot.innerHTML = "";
  const pill = document.createElement("div");
  pill.className = isError ? "toast-pill error" : "toast-pill";
  pill.textContent = message;
  slot.appendChild(pill);
  setTimeout(() => {
    if (pill.parentNode === slot) {
      pill.remove();
    }
  }, 2600);
}
