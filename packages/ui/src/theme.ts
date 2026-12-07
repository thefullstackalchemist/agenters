import { stored } from "./storage";

export type ThemePref = "system" | "light" | "dark";
const KEY = "agenters.theme";

export function loadThemePref(): ThemePref {
  const v = stored.get(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

/** "system" removes the override so CSS follows prefers-color-scheme. */
export function applyTheme(pref: ThemePref): void {
  const root = document.documentElement;
  if (pref === "system") delete root.dataset.theme;
  else root.dataset.theme = pref;
  stored.set(KEY, pref);
}
