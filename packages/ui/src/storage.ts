import { useState } from "react";

/**
 * Browser storage for small per-viewer preferences (list width, folded groups, drafts). Storage can be
 * blocked (private window, cleared site data): reads then fall back and writes are skipped.
 */
export const stored = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  /** null removes the key. */
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* storage blocked: just not remembered */
    }
  },
};

/** State kept in browser storage as a string (null: not set). */
export function useStoredString(key: string): [string | null, (v: string | null) => void] {
  const [value, setValue] = useState(() => stored.get(key));
  return [value, (v) => (setValue(v), stored.set(key, v))];
}
