/** Cursor's plan usage, from its CLI: `grok usage --json` ({ plan, usedPercent, resetsAt }). */
import { execFile } from "node:child_process";
import type { UsageCapability, UsageInfo } from "@agenters/core";
import { findGrok } from "./chat.js";

export function parseCursorUsage(text: string): Omit<UsageInfo, "fetchedAt"> {
  const j = JSON.parse(text) as { status?: string; plan?: string; usedPercent?: number; resetsAt?: string | null; error?: string; message?: string };
  if (typeof j.usedPercent !== "number") throw new Error(j.error ?? j.message ?? "Cursor didn't report usage.");
  const resets = j.resetsAt
    ? new Date(j.resetsAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", " at").replace(/\s?([AP])M$/, (_, m: string) => `${m.toLowerCase()}m`)
    : undefined;
  return { plan: j.plan, limits: [{ label: `${j.plan ? `${j.plan} plan` : "Plan"}`, percent: Math.min(100, j.usedPercent), resets }], raw: text.trim() };
}

export const cursorUsage: UsageCapability = {
  available: () => !!findGrok(),
  fetch(timeoutMs = 25_000) {
    return new Promise<UsageInfo>((resolve, reject) => {
      const bin = findGrok();
      if (!bin) return reject(new Error("Cursor's CLI isn't installed."));
      execFile(bin, ["usage", "--json"], { timeout: timeoutMs }, (err, stdout, stderr) => {
        try {
          resolve({ ...parseCursorUsage(stdout), fetchedAt: new Date().toISOString() });
        } catch (e) {
          // Not signed in, for example: grok says so on stderr.
          reject(new Error((stderr || (err?.message ?? "") || (e as Error).message).trim().split("\n")[0]!));
        }
      });
    });
  },
};
