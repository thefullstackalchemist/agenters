import { useState } from "react";
import { useAgents } from "./agents";
import type { RemoteEventType, RepoPatrol } from "@agenters/shared";
import type { Api, ConnectionInfo } from "./api";

const EVENTS: { type: RemoteEventType; label: string }[] = [
  { type: "ci.failed", label: "Failed pipelines" },
  { type: "pr.comment", label: "Comments" },
  { type: "pr.review", label: "Reviews" },
  { type: "pr.conflict", label: "Merge conflicts" },
];
const OFF: RepoPatrol = { enabled: false, events: ["ci.failed", "pr.conflict"], authors: [] };

/** Per-repo auto-fix rules for one connection. Off unless turned on for a repo. */
export function RepoPatrols({ api, c, onDone }: { api: Api; c: ConnectionInfo; onDone: () => void }) {
  const autoAgent = useAgents().list.find((a) => a.capabilities.chat)?.displayName ?? "your first installed agent";
  return (
    <div className="form sub-form repo-patrols">
      <h3>Auto-fix ({c.account})</h3>
      <p className="muted small">
        For a repo you turn on: when one of these happens on <strong>your own PR</strong>, an agent fixes it in a variant of the PR branch and commits. It may edit files there without asking; commands still ask you, and you push. One variant per PR branch (later events go to the same chat), at most two fixes at a time.
      </p>
      <p className="muted small">
        Auto-fix always starts a <strong>new chat</strong> with {autoAgent}: Agenters isn't smart enough yet to pick which of your agents or open chats should take it. To hand a fix to an agent or a chat you choose, use <em>Fix…</em> on the event in Activity.
      </p>
      {c.repos.length === 0 && <p className="muted small">Pick repos to watch first.</p>}
      <ul>
        {c.repos.map((repo) => (
          <RepoRule key={repo} api={api} c={c} repo={repo} />
        ))}
      </ul>
      <div className="row">
        <button className="ghost" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function RepoRule({ api, c, repo }: { api: Api; c: ConnectionInfo; repo: string }) {
  const [rule, setRule] = useState<RepoPatrol>(c.patrols?.[repo] ?? OFF);
  const [authors, setAuthors] = useState((c.patrols?.[repo]?.authors ?? []).join(", "));
  const [error, setError] = useState<string | null>(null);
  const save = async (next: RepoPatrol) => {
    setRule(next);
    setError(null);
    try {
      await api.setRepoPatrol(c.id, repo, next);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const needsAuthors = rule.enabled && rule.events.some((t) => t === "pr.comment" || t === "pr.review") && !rule.authors.length;
  return (
    <li className={`repo-rule ${rule.enabled ? "on" : ""}`}>
      <label className="check">
        <input type="checkbox" checked={rule.enabled} onChange={(e) => void save({ ...rule, enabled: e.target.checked })} />
        <span className="mono">{repo}</span>
      </label>
      {rule.enabled && (
        <div className="repo-rule-body">
          <div className="chips">
            {EVENTS.map((ev) => (
              <label key={ev.type} className="check">
                <input
                  type="checkbox"
                  checked={rule.events.includes(ev.type)}
                  onChange={() => void save({ ...rule, events: rule.events.includes(ev.type) ? rule.events.filter((t) => t !== ev.type) : [...rule.events, ev.type] })}
                />
                <span>{ev.label}</span>
              </label>
            ))}
          </div>
          <label className="field">
            <span>Trusted commenters (logins, comma-separated)</span>
            <input
              className="mono"
              value={authors}
              placeholder="your teammates' logins"
              onChange={(e) => setAuthors(e.target.value)}
              onBlur={() => void save({ ...rule, authors: authors.split(/[,\s]+/).map((a) => a.trim()).filter(Boolean) })}
            />
          </label>
          {needsAuthors && <small className="help">Comments and reviews only start a fix when they come from someone listed here.</small>}
        </div>
      )}
      {error && <div className="chat-error">{error}</div>}
    </li>
  );
}
