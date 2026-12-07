import { useEffect, useRef, useState, type CSSProperties } from "react";
import { timeAgo, usageLabel, usageResets } from "@agenters/shared";
import type { Api, UsageState } from "./api";
import { useAgents } from "./agents";
import { AgentGlyph } from "./components/AgentGlyph";
import { UsageRow } from "./components/UsageBars";

/** Every agent that reports plan usage gets its own logo meter in the header. */
export function UsageMeters({ api }: { api: Api }) {
  const agents = useAgents().list.filter((a) => a.capabilities.usage);
  return (
    <>
      {agents.map((a, i) => (
        <UsageMeter key={a.id} api={api} agent={a.id} quietErrors={i > 0} />
      ))}
    </>
  );
}

/**
 * One agent's plan usage (Claude Code's /usage, Cursor's `grok usage`): its logo drains as the plan is used,
 * details on click. `quietErrors`: hide it while it only has an error (e.g. Cursor's CLI not signed in).
 */
export function UsageMeter({ api, agent, quietErrors = false }: { api: Api; agent: string; quietErrors?: boolean }) {
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const agents = useAgents();
  const agentName = agents.get(usage?.agent ?? "")?.displayName ?? "the agent";

  useEffect(() => {
    api.usage(false, agent).then(setUsage, () => {});
    return api.subscribe((type, data) => type === "usage" && (data as UsageState).agent === agent && setUsage(data as UsageState));
  }, [api, agent]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const limits = usage?.info?.limits ?? [];
  if (!usage || (!limits.length && !usage.info?.raw && (!usage.error || quietErrors))) return null;
  // The logo shows the current session when there is one (the limit you run into first); the tooltip and popup have the rest.
  const shown = limits.find((l) => /session/i.test(l.label)) ?? limits[0];
  const summary = limits.length
    ? `${agentName} usage · ${limits.map((l) => `${usageLabel(l.label)} ${Math.round(l.percent)}%${l.resets ? ` (resets ${usageResets(l.resets)})` : ""}`).join(" · ")}`
    : `Plan usage (from ${agentName})`;

  const refresh = async () => {
    setRefreshing(true);
    try {
      setUsage(await api.usage(true, agent));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="usage" ref={box} style={{ "--agent-color": agents.brand(usage.agent).color } as CSSProperties}>
      <button className="usage-chip usage-glyph" onClick={() => setOpen(!open)} aria-expanded={open} title={summary} aria-label={summary}>
        {limits.length ? (
          <AgentGlyph brand={agents.brand(usage.agent)} size={26} active drained={shown!.percent} />
        ) : (
          <span className="usage-mini-label">Usage</span>
        )}
      </button>
      {open && (
        <div className="usage-pop" role="dialog" aria-label="Plan usage">
          <div className="usage-pop-head">
            <strong>Plan usage</strong>
            <button className="ghost" onClick={refresh} disabled={refreshing}>
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          {usage.info?.plan && <p className="usage-plan">{usage.info.plan}</p>}
          {limits.map((l) => (
            <UsageRow key={l.label} limit={l} />
          ))}
          {!limits.length && usage.info?.raw && <pre className="usage-raw">{usage.info.raw}</pre>}
          {usage.error && <p className="usage-error">Couldn't refresh: {usage.error}</p>}
          <p className="usage-foot">
            Updated {timeAgo(usage.at)} · from {agentName}
          </p>
        </div>
      )}
    </div>
  );
}
