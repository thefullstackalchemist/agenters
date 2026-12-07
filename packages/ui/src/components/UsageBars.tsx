import { usageLabel, usageLevel, type UsageLimit } from "@agenters/shared";

/** Thin bar filled to `percent`, green / amber / red by level. */
export function UsageBar({ percent, big = false }: { percent: number; big?: boolean }) {
  return (
    <span className={`usage-bar ${big ? "big" : ""}`}>
      <i style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </span>
  );
}

/** Full row: label, "% used", bar and reset time. */
export function UsageRow({ limit, short = false }: { limit: UsageLimit; short?: boolean }) {
  return (
    <div className={`usage-row ${usageLevel(limit.percent)}`}>
      <div className="usage-row-top">
        <span>{short ? usageLabel(limit.label) : limit.label}</span>
        <span className="usage-pct">{short ? `${Math.round(limit.percent)}%` : `${Math.round(limit.percent)}% used`}</span>
      </div>
      <UsageBar percent={limit.percent} big />
      {limit.resets && <div className="usage-resets">Resets {limit.resets}</div>}
    </div>
  );
}
