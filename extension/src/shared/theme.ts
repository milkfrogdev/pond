import type { ThemePreference } from "./protocol";

export function resolveEffectiveTheme(pref: ThemePreference): "light" | "dark" {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyTheme(pref: ThemePreference): "light" | "dark" {
  const effective = resolveEffectiveTheme(pref);
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = effective;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  });
  return effective;
}
