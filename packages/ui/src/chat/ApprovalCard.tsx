import { useState } from "react";
import { ASSISTANT_ID } from "@agenters/shared";
import type { Api, Approval } from "../api";
import { useAgents } from "../agents";
import { AskCard } from "./AskCard";

/** Approve / Always allow <tool> / Allow everything / Deny for one permission request. */
export function ApprovalCard({ a, api }: { a: Approval; api: Api }) {
  const [busy, setBusy] = useState(false);
  const agents = useAgents();
  const name = a.agent === ASSISTANT_ID ? "Agenters" : (agents.get(a.agent)?.displayName ?? "The agent");
  const decide = async (d: "allow" | "deny", scope: "once" | "tool" | "all" = "once") => {
    setBusy(true);
    await api.decide(a.id, d, scope).catch(() => setBusy(false));
  };
  if (a.ask)
    return (
      <AskCard
        ask={a.ask}
        name={name}
        busy={busy}
        decide={async (d, extra) => {
          setBusy(true);
          await api.decide(a.id, d, "once", extra).catch(() => setBusy(false));
        }}
      />
    );
  return (
    <div className="approval">
      <div className="approval-head">
        <span className="approval-icon">!</span>
        <div>
          <strong>{name} wants permission</strong>
          <div className="approval-what">{a.summary.replace(/^Permission requested: /, "")}</div>
        </div>
      </div>
      <div className="approval-actions">
        <button className="primary" disabled={busy} onClick={() => decide("allow")}>
          Approve
        </button>
        {a.canRemember && a.tool && (
          <button className="ghost" disabled={busy} onClick={() => decide("allow", "tool")} title={`Allow ${a.tool} without asking for the rest of this chat`}>
            Always allow {a.tool}
          </button>
        )}
        {a.canRemember && (
          <button className="ghost" disabled={busy} onClick={() => decide("allow", "all")} title="Allow every tool without asking for the rest of this chat">
            Allow everything
          </button>
        )}
        <button className="ghost danger" disabled={busy} onClick={() => decide("deny")}>
          Deny
        </button>
      </div>
    </div>
  );
}
