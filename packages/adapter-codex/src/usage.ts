/**
 * Codex's plan usage, from its app-server: account/rateLimits/read gives each limit window (e.g. 5 hours, a
 * week, or 30 days on the free plan) with the percent used and when it resets.
 */
import type { UsageCapability, UsageInfo } from "@agenters/core";
import { AppServer, findCodex } from "./appserver.js";

interface Window {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}
interface Snapshot {
  primary: Window | null;
  secondary: Window | null;
  planType: string | null;
}

const windowLabel = (mins: number | null) =>
  mins === 300 ? "5-hour limit" : mins === 10080 ? "Weekly limit" : mins && mins % 1440 === 0 ? `${mins / 1440}-day limit` : mins && mins % 60 === 0 ? `${mins / 60}-hour limit` : "Limit";

const resetsText = (unixSec: number | null) =>
  unixSec
    ? new Date(unixSec * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", " at").replace(/\s?([AP])M$/, (_, m: string) => `${m.toLowerCase()}m`)
    : undefined;

export function parseCodexUsage(res: { rateLimits?: Snapshot | null }): Omit<UsageInfo, "fetchedAt"> {
  const s = res.rateLimits;
  if (!s) throw new Error("Codex didn't report usage.");
  const plan = s.planType ? s.planType[0]!.toUpperCase() + s.planType.slice(1) : undefined;
  const limits = [s.primary, s.secondary]
    .filter((w): w is Window => !!w)
    .map((w) => ({ label: windowLabel(w.windowDurationMins), percent: Math.min(100, w.usedPercent), resets: resetsText(w.resetsAt) }));
  if (!limits.length) throw new Error("Codex didn't report any limits.");
  return { plan, limits, raw: JSON.stringify(s) };
}

export const codexUsage: UsageCapability = {
  available: () => !!findCodex(),
  async fetch(timeoutMs = 25_000) {
    const bin = findCodex();
    if (!bin) throw new Error("Codex isn't installed.");
    const server = await AppServer.open(bin);
    const timer = setTimeout(() => server.close(), timeoutMs);
    try {
      await server.initialize("1");
      const res = await server.request<{ rateLimits?: Snapshot }>("account/rateLimits/read", {});
      return { ...parseCodexUsage(res), fetchedAt: new Date().toISOString() };
    } catch (e) {
      // Not signed in, for example.
      throw new Error(/auth|login|sign/i.test((e as Error).message) ? "Not signed in to Codex. Run: codex login" : (e as Error).message);
    } finally {
      clearTimeout(timer);
      server.close();
    }
  },
};
