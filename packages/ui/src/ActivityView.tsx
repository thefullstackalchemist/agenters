import { useCallback, useEffect, useMemo, useState } from "react";
import type { Api, RemoteEvent } from "./api";
import { useStoredString } from "./storage";
import { timeAgo } from "./format";
import { HandoffActions } from "./Handoff";
import { Beacons } from "./Beacons";

const TYPE_LABEL: Record<RemoteEvent["type"], string> = {
  "pr.comment": "Comment",
  "pr.review": "Review",
  "pr.review_requested": "Review requested",
  "pr.conflict": "Merge conflict",
  "ci.failed": "Pipeline failed",
  "ci.passed": "Pipeline passed",
};
/** Plural labels for the summary tiles. */
const TYPE_PLURAL: Record<RemoteEvent["type"], string> = {
  "pr.comment": "Comments",
  "pr.review": "Reviews",
  "pr.review_requested": "Reviews requested",
  "pr.conflict": "Merge conflicts",
  "ci.failed": "Pipelines failed",
  "ci.passed": "Pipelines passed",
};
/** Most pressing first. */
const TYPE_ORDER: RemoteEvent["type"][] = ["ci.failed", "pr.conflict", "pr.review", "pr.comment", "pr.review_requested", "ci.passed"];

const WINDOWS = [
  { key: "15m", label: "15 min", ms: 15 * 60_000, phrase: "the last 15 minutes" },
  { key: "1h", label: "1 hour", ms: 60 * 60_000, phrase: "the last hour" },
  { key: "1d", label: "1 day", ms: 24 * 60 * 60_000, phrase: "the last day" },
] as const;

/**
 * What happened on watched repos, recent first: counts for a time window (15 min, 1 hour, 1 day), and the
 * events of a kind once you click its count. Read events are hidden unless asked for, so the past doesn't
 * nag. Comment text is other people's words: shown as plain text, never rendered or obeyed.
 */
export function ActivityView({ api }: { api: Api }) {
  const [events, setEvents] = useState<RemoteEvent[] | null>(null);
  const [repo, setRepo] = useState("");
  const [connected, setConnected] = useState<boolean | null>(null);
  const [windowKey, setWindowKey] = useStoredString("agenters.activity.window");
  const [showRead, setShowRead] = useState(false);
  const [open, setOpen] = useState<RemoteEvent["type"] | "all" | null>(null);
  // Read while you're here: stays on screen until you leave, so it doesn't vanish from under your cursor.
  const [readHere, setReadHere] = useState<Set<string>>(new Set());
  const win = WINDOWS.find((w) => w.key === windowKey) ?? WINDOWS[1];
  const load = useCallback(() => {
    api.remoteEvents({ repo: repo || undefined }).then((r) => setEvents(r.events), () => setEvents([]));
  }, [api, repo]);
  useEffect(() => {
    load();
    api.connections().then((r) => setConnected(r.connections.some((c) => c.repos.length > 0)), () => {});
    return api.subscribe((t) => (t === "remote" || t === "connections" || t === "remote.read") && load());
  }, [api, load]);
  const repos = useMemo(() => [...new Set((events ?? []).map((e) => e.repo))].sort(), [events]);
  const unread = (events ?? []).filter((e) => !e.read);
  const since = Date.now() - win.ms;
  const recent = (events ?? []).filter((e) => Date.parse(e.at) >= since);
  const hiddenRead = recent.filter((e) => e.read && !readHere.has(e.id)).length;
  const inView = showRead ? recent : recent.filter((e) => !e.read || readHere.has(e.id));
  const counts = TYPE_ORDER.map((t) => ({ type: t, n: inView.filter((e) => e.type === t).length })).filter((c) => c.n > 0);
  const listed = open === null ? [] : open === "all" ? inView : inView.filter((e) => e.type === open);

  return (
    <article className="detail activity">
      <div className="activity-head">
        <h1>Activity</h1>
        {unread.length > 0 && (
          <button className="ghost" onClick={() => void api.markRemoteRead("all").then(load)}>
            Mark all read
          </button>
        )}
      </div>
      <Beacons api={api} />
      {connected === false && (
        <div className="banner warn">
          Connect GitHub or Bitbucket and pick repos in <a href="#/settings">Settings</a> to see PR comments and pipelines here.
        </div>
      )}
      <div className="row act-controls">
        <div className="chips" role="group" aria-label="Time window">
          {WINDOWS.map((w) => (
            <button key={w.key} className={win.key === w.key ? "on" : ""} onClick={() => (setWindowKey(w.key), setOpen(null))}>
              {w.label}
            </button>
          ))}
        </div>
        {repos.length > 1 && (
          <select value={repo} onChange={(e) => setRepo(e.target.value)} aria-label="Repository">
            <option value="">All repos</option>
            {repos.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
        {(hiddenRead > 0 || showRead) && (
          <label className="check act-show-read">
            <input type="checkbox" checked={showRead} onChange={(e) => setShowRead(e.target.checked)} />
            <span>Show read ({hiddenRead})</span>
          </label>
        )}
      </div>
      {events === null ? (
        <div className="empty">Loading…</div>
      ) : counts.length === 0 ? (
        <div className="empty">Nothing new in {win.phrase}.</div>
      ) : (
        <div className="act-stats">
          {counts.map((c) => (
            <button key={c.type} className={`act-stat ${c.type.replace(".", "-")} ${open === c.type ? "on" : ""}`} aria-expanded={open === c.type} onClick={() => setOpen(open === c.type ? null : c.type)}>
              <strong>{c.n}</strong>
              <span>{c.n === 1 ? TYPE_LABEL[c.type] : TYPE_PLURAL[c.type]}</span>
            </button>
          ))}
          {counts.length > 1 && (
            <button className={`act-stat all ${open === "all" ? "on" : ""}`} aria-expanded={open === "all"} onClick={() => setOpen(open === "all" ? null : "all")}>
              <strong>{inView.length}</strong>
              <span>Show all</span>
            </button>
          )}
        </div>
      )}
      {listed.length > 0 && (
        <ul className="activity-list">
          {listed.map((e) => (
            <li key={e.id} className={`act ${e.type.replace(".", "-")} ${e.read ? "" : "unread"}`}>
              <div className="act-top">
                <span className="act-type">{TYPE_LABEL[e.type]}</span>
                <span className="act-where">
                  {e.repo}
                  {e.pr && ` · #${e.pr.number}${e.pr.title ? ` ${e.pr.title}` : ""}`}
                  {!e.pr && e.ci?.branch && ` · ${e.ci.branch}`}
                </span>
                <span className="muted small">{timeAgo(e.at)}</span>
              </div>
              <div className="act-meta muted small">
                {e.author && <span>{e.self ? "You" : e.author}</span>}
                {e.file && (
                  <span className="mono">
                    {e.file.path}
                    {e.file.line ? `:${e.file.line}` : ""}
                  </span>
                )}
                {e.ci && <span>{e.ci.name}</span>}
                {e.pr?.mine && <span>your PR</span>}
              </div>
              {e.body && <p className="act-body">{e.body}</p>}
              <a href={e.url} target="_blank" rel="noreferrer" onClick={() => !e.read && (setReadHere((s) => new Set(s).add(e.id)), void api.markRemoteRead([e.id]))}>
                Open on {e.host === "github" ? "GitHub" : "Bitbucket"} →
              </a>
              <HandoffActions api={api} e={e} />
              {e.autoSkipped && !e.handoff && <small className="muted act-skipped">Not auto-fixed: {e.autoSkipped}.</small>}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
