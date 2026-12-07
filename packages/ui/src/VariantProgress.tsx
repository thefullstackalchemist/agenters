import { useCallback, useEffect, useState } from "react";
import type { VariantStep } from "@agenters/shared";
import type { Api, VariantInfo } from "./api";
import { go } from "./routes";
import { useAgents } from "./agents";
import { shortPath } from "./format";

export const goVariant = (id: string) => (location.hash = `/v/${encodeURIComponent(id)}`);

/** Variants still being made, or whose first chat hasn't started, or that failed: listed above the chats until dealt with. */
export const isPending = (v: VariantInfo) => v.status === "preparing" || v.status === "failed" || !!v.pendingChat;

export function usePendingVariants(api: Api): VariantInfo[] {
  const [list, setList] = useState<VariantInfo[]>([]);
  const load = useCallback(() => void api.variants().then((r) => setList(r.variants.filter(isPending)), () => {}), [api]);
  useEffect(() => {
    load();
    return api.subscribe((t) => t === "variants" && load());
  }, [api, load]);
  return list;
}

/** One-line status, for the list row. */
export function variantStatusText(v: VariantInfo, agentName: string): string {
  if (v.status === "failed" || (v.error && !v.sessionId)) return "Failed";
  if (v.step === "starting") return `Starting ${agentName}…`;
  if (v.status === "preparing") return STEP_LABEL[v.step ?? "copying"];
  return "Ready";
}

const STEP_LABEL: Record<VariantStep, string> = {
  copying: "Copying the project…",
  cleaning: "Cleaning the copy…",
  branch: "Switching to the branch…",
  starting: "Starting the chat…",
};
const ORDER: VariantStep[] = ["copying", "cleaning", "branch", "starting"];

function useElapsed(since: string, running: boolean): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** A variant being made: its steps as they happen. Opens the chat once it has started. */
export function VariantProgress({ api, id }: { api: Api; id: string }) {
  const [v, setV] = useState<VariantInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agent = useAgents().list.find((a) => a.capabilities.chat);
  const name = agent?.displayName ?? "the agent";

  useEffect(() => {
    api.variant(id).then(setV, (e: Error) => setError(e.message));
    return api.subscribe((t, d) => {
      const next = (d as { variant?: VariantInfo }).variant;
      if (t === "variants" && next?.id === id) setV(next);
    });
  }, [api, id]);
  // The chat started: go to it.
  useEffect(() => void (v?.sessionId && go.session(v.sessionId)), [v?.sessionId]);

  const failed = v?.status === "failed" || (!!v?.error && !v.sessionId);
  const working = !!v && !failed && (v.status === "preparing" || !!v.pendingChat);
  const elapsed = useElapsed(v?.createdAt ?? new Date().toISOString(), working);
  if (error) return <article className="detail"><div className="chat-error">{error}</div></article>;
  if (!v) return <article className="detail"><div className="empty">Loading…</div></article>;

  const steps = ORDER.filter((s) => s !== "starting" || v.pendingChat || v.sessionId || v.step === "starting");
  // The step in progress, or the one it failed at; past the end once everything is done.
  const at = working || failed ? ORDER.indexOf(v.step ?? "copying") : ORDER.length;
  return (
    <article className="detail variant-progress">
      <h1>
        {failed ? "Couldn't prepare the variant" : working ? "Preparing a variant" : "Variant ready"} <span className="branch">⎇ {v.branch}</span>
      </h1>
      <p className="muted">
        A copy of <code>{shortPath(v.project)}</code> on its own branch{working ? ` · ${elapsed}` : ""}
      </p>
      <ol className="steps-list">
        {steps.map((s, i) => {
          const state = failed && i === at ? "failed" : i < at ? "done" : i === at && working ? "now" : "todo";
          return (
            <li key={s} className={state}>
              <span className="mark" aria-hidden="true">{state === "done" ? "✓" : state === "failed" ? "✕" : state === "now" ? <span className="spinner" /> : "·"}</span>
              {s === "starting" ? `Starting ${name}` : STEP_LABEL[s].replace("…", "")}
            </li>
          );
        })}
      </ol>
      {working && <p className="muted small">Large projects take a while to copy. You can leave this page: the chat starts by itself and shows up in the list.</p>}
      {failed && <div className="chat-error">{v.error}</div>}
      <div className="row">
        {failed && v.status === "failed" && (
          <button onClick={() => api.discardVariant(v.id, false).then(go.home, (e: Error) => setError(e.message))}>Dismiss</button>
        )}
        {v.status === "active" && !v.pendingChat && !v.sessionId && (
          <button className="primary" onClick={() => go.newChat(v.path)}>
            Start a chat in this copy
          </button>
        )}
      </div>
    </article>
  );
}
