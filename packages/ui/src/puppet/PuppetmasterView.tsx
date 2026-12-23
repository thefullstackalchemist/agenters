import { useEffect, useMemo, useState } from "react";
import type { PlanEdit, PuppetActor, PuppetRun, Workstream } from "@agenters/shared";
import type { Api } from "../api";
import { shortPath, timeAgo } from "../format";
import { RagdollIcon } from "../layout/TopBar";
import { Markdown } from "../markdown";
import { go } from "../routes";
import { COLUMNS, RUN_LABEL, WS_LABEL, attentionOf, moveTicket, planEdits, stepsOf, type Attention } from "./model";

/** Puppetmaster: tasks → analyst → plan → workers ⇄ supervisor → your review → closed, run by run. */
export function PuppetmasterView({ api }: { api: Api }) {
  const [runs, setRuns] = useState<PuppetRun[] | null>(null);
  const [sel, setSel] = useState<{ run?: string; ws?: string }>({});
  useEffect(() => {
    void api.puppetRuns().then((r) => setRuns(r.runs), () => setRuns([]));
    return api.subscribe((type, data) => {
      if (type !== "puppetmaster") return;
      const run = (data as { run: PuppetRun }).run;
      setRuns((list) => (list?.some((r) => r.id === run.id) ? list.map((r) => (r.id === run.id ? run : r)) : [run, ...(list ?? [])]));
    });
  }, [api]);
  const attention = useMemo(() => attentionOf(runs ?? []), [runs]);
  const run = runs?.find((r) => r.id === sel.run) ?? runs?.find((r) => attention.some((a) => a.run === r)) ?? runs?.[0];
  const open = (a: Attention) => setSel({ run: a.run.id, ws: a.ws?.id });
  const replace = (r: PuppetRun) => setRuns((list) => list?.map((x) => (x.id === r.id ? r : x)) ?? null);

  return (
    <article className="detail puppet pm">
      <header className="puppet-head">
        <span className="puppet-mark">
          <RagdollIcon size={30} />
        </span>
        <div>
          <h1>Puppetmaster</h1>
          <p className="note">An analyst plans, workers build in their own variants, a supervisor keeps them moving, and you decide what ships.</p>
        </div>
        <a className="button" href="#/linear">
          Assign tickets from Linear →
        </a>
      </header>

      {runs === null ? (
        <div className="empty">Loading…</div>
      ) : !runs.length ? (
        <EmptyState />
      ) : (
        <>
          {attention.length > 0 && <Inbox items={attention} onOpen={open} />}
          <nav className="pm-runs" aria-label="Runs">
            {runs.map((r) => {
              const n = attention.filter((a) => a.run === r).length;
              return (
                <button key={r.id} className={`pm-run-tab ${r === run ? "on" : ""} ${r.status}`} onClick={() => setSel({ run: r.id })}>
                  <i className={`pm-dot ${r.status}`} />
                  <span className="pm-run-name">{r.tickets.length === 1 ? r.tickets[0]!.identifier : `${r.tickets.length} tickets`}</span>
                  <span className="pm-run-when">{timeAgo(r.createdAt)}</span>
                  {n > 0 && <span className="count">{n}</span>}
                </button>
              );
            })}
          </nav>
          {run && (
            <RunView
              key={run.id}
              api={api}
              run={run}
              wsId={run.id === sel.run || !sel.run ? sel.ws : undefined}
              onPick={(ws) => setSel({ run: run.id, ws })}
              onRun={replace}
              onRemoved={() => (setRuns((l) => l?.filter((x) => x.id !== run.id) ?? null), setSel({}))}
            />
          )}
        </>
      )}
    </article>
  );
}

function EmptyState() {
  return (
    <div className="pm-empty">
      <div className="pm-empty-flow" aria-hidden="true">
        {["Tasks", "Analyst", "Workers", "You", "Shipped"].map((s, i) => (
          <span key={s}>
            {i > 0 && <i>→</i>}
            <b>{s}</b>
          </span>
        ))}
      </div>
      <h2>Nothing assigned yet</h2>
      <p className="note">
        Open <a href="#/linear">Linear</a>, select a ticket or a group of up to 15, and choose <strong>Assign to Puppetmaster</strong>.
      </p>
    </div>
  );
}

function Inbox({ items, onOpen }: { items: Attention[]; onOpen: (a: Attention) => void }) {
  return (
    <section className="pm-inbox" aria-label="Needs you">
      <h2>
        <span className="pm-pulse" /> {items.length} thing{items.length === 1 ? "" : "s"} need{items.length === 1 ? "s" : ""} you
      </h2>
      <div className="pm-inbox-list">
        {items.slice(0, 6).map((a, i) => (
          <button key={i} className={`pm-inbox-item ${a.kind}`} onClick={() => onOpen(a)}>
            <span className="pm-inbox-kind">{a.kind === "plan" ? "Plan" : a.kind === "review" ? "Review" : "Question"}</span>
            <span className="pm-inbox-text">
              {a.ws ? <b>{a.ws.name}: </b> : null}
              {a.text}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function RunView({ api, run, wsId, onPick, onRun, onRemoved }: { api: Api; run: PuppetRun; wsId?: string; onPick: (ws?: string) => void; onRun: (r: PuppetRun) => void; onRemoved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<unknown>) =>
    p.then(
      (r) => {
        if (r && typeof r === "object" && "workstreams" in r) onRun(r as PuppetRun);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  const live = run.status === "starting" || run.status === "analyzing" || run.status === "running" || run.status === "awaiting-plan";
  const ws = run.workstreams.find((w) => w.id === wsId);
  return (
    <section className="pm-run">
      <div className="pm-run-head">
        <span className={`run-status ${run.status}`}>{RUN_LABEL[run.status]}</span>
        <span className="pm-run-title">{run.tickets.length === 1 ? `${run.tickets[0]!.identifier}: ${run.tickets[0]!.title}` : `${run.tickets.length} tickets`}</span>
        <span className="run-meta" title={run.project}>
          {shortPath(run.project)} · {run.push ? "pushes when approved" : "stays local"}
          {run.updateTracker ? ` · updates ${run.source}` : ""}
        </span>
        {live ? (
          <button className="ghost danger" onClick={() => void act(api.puppetCancel(run.id))}>
            Stop run
          </button>
        ) : (
          <button className="ghost" onClick={() => void act(api.puppetRemove(run.id).then(onRemoved))} title="Remove from the list (variants and branches stay)">
            Remove
          </button>
        )}
      </div>
      <Stepper run={run} />
      {run.error && <div className="chat-error">{run.error}</div>}
      {error && <div className="chat-error">{error}</div>}
      {run.status === "analyzing" && (
        <div className="pm-thinking">
          <span className="pm-spinner" /> The analyst is reading {run.tickets.map((t) => t.identifier).join(", ")} and the code, looking for dependencies and clashes…
        </div>
      )}
      {run.status === "awaiting-plan" ? (
        <PlanGate api={api} run={run} onRun={onRun} onError={setError} />
      ) : (
        <>
          {run.analysis && <Analysis run={run} />}
          {run.workstreams.length > 0 && (
            <div className={`pm-work ${ws ? "with-inspector" : ""}`}>
              <Board run={run} selected={ws?.id} onPick={onPick} />
              {ws && <Inspector key={ws.id} api={api} run={run} ws={ws} act={act} onClose={() => onPick(undefined)} />}
            </div>
          )}
        </>
      )}
      <Timeline run={run} ws={ws} />
    </section>
  );
}

function Stepper({ run }: { run: PuppetRun }) {
  return (
    <ol className="pm-steps">
      {stepsOf(run).map((s) => (
        <li key={s.key} className={`pm-step ${s.state}`}>
          <span className="pm-step-dot">{s.state === "done" ? "✓" : s.state === "error" ? "!" : s.state === "skipped" ? "–" : ""}</span>
          <span className="pm-step-label">{s.label}</span>
          {s.sub && <span className="pm-step-sub">{s.sub}</span>}
        </li>
      ))}
    </ol>
  );
}

function Analysis({ run }: { run: PuppetRun }) {
  const a = run.analysis!;
  const [open, setOpen] = useState(false);
  return (
    <div className="pm-analysis">
      <div className="pm-analysis-head">
        <ActorIcon actor="analyst" /> <b>Analyst</b>
        {run.analysisText && (
          <button className="link" onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Full answer"}
          </button>
        )}
      </div>
      <Markdown text={a.summary} />
      {(a.dependencies.length > 0 || a.conflicts.length > 0) && (
        <div className="pm-links">
          {a.dependencies.map((d, i) => (
            <span key={`d${i}`} className="pm-link dep" title={d.note}>
              <code>{d.ticket}</code> needs <code>{d.dependsOn}</code>
            </span>
          ))}
          {a.conflicts.map((c, i) => (
            <span key={`c${i}`} className="pm-link clash" title={c.note}>
              {c.tickets.map((t) => (
                <code key={t}>{t}</code>
              ))}{" "}
              clash
            </span>
          ))}
        </div>
      )}
      {open && run.analysisText && (
        <div className="run-analysis-text">
          <Markdown text={run.analysisText} />
        </div>
      )}
    </div>
  );
}

/** The plan gate: the analyst's split as cards you can rearrange, then start. */
function PlanGate({ api, run, onRun, onError }: { api: Api; run: PuppetRun; onRun: (r: PuppetRun) => void; onError: (e: string | null) => void }) {
  const [edits, setEdits] = useState<PlanEdit[]>(() => planEdits(run));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
  const notes = new Map(run.workstreams.map((w) => [w.name, w.notes]));
  const changed = JSON.stringify(edits) !== JSON.stringify(planEdits(run));
  const send = async (p: Promise<PuppetRun>) => {
    setBusy(true);
    onError(null);
    await p.then(onRun, (e: Error) => onError(e.message));
    setBusy(false);
  };
  return (
    <div className="pm-plan">
      {run.analysis && <Analysis run={run} />}
      <h3 className="pm-plan-title-row">The plan · move tickets between workstreams, rename them, then start</h3>
      <div className="pm-plan-cols">
        {edits.map((e, i) => (
          <div key={i} className="pm-plan-card">
            <input className="pm-plan-name" value={e.name} onChange={(x) => setEdits(edits.map((y, j) => (j === i ? { ...y, name: x.target.value } : y)))} aria-label="Workstream name" />
            <div className="pm-plan-sub">
              1 worker · {e.tickets.length} ticket{e.tickets.length === 1 ? "" : "s"}
              {e.after?.length ? ` · waits for ${e.after.join(", ")}` : ""}
            </div>
            {notes.get(e.name) && <Notes text={notes.get(e.name)!} />}
            <ul>
              {e.tickets.map((t) => (
                <li key={t} className="pm-plan-ticket">
                  <code>{t}</code>
                  <span className="pm-plan-title">{byId.get(t)?.title}</span>
                  <select value={i} onChange={(x) => setEdits(moveTicket(edits, t, Number(x.target.value)))} aria-label={`Move ${t}`} title="Move to another workstream">
                    {edits.map((o, j) => (
                      <option key={j} value={j}>
                        {j === i ? "Here" : `→ ${o.name}`}
                      </option>
                    ))}
                    <option value={edits.length}>→ New workstream</option>
                  </select>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="pm-plan-actions">
        <button className="primary puppet-go" disabled={busy} onClick={() => void send(api.puppetApprovePlan(run.id, changed ? edits : undefined))}>
          <RagdollIcon size={16} />
          Start {edits.length} worker{edits.length === 1 ? "" : "s"}
        </button>
        {changed && (
          <button className="link" onClick={() => setEdits(planEdits(run))}>
            Undo my changes
          </button>
        )}
        <span className="pm-or">or</span>
        <input className="pm-replan" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tell the analyst what to change…" />
        <button disabled={busy || !note.trim()} onClick={() => void send(api.puppetReplan(run.id, note))}>
          Re-plan
        </button>
      </div>
    </div>
  );
}

/** The analyst's notes for a workstream: four lines, the rest on request. */
function Notes({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 280;
  return (
    <div className={`pm-plan-notes ${long && !open ? "clamped" : ""}`}>
      {text}
      {long && (
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

function Board({ run, selected, onPick }: { run: PuppetRun; selected?: string; onPick: (ws?: string) => void }) {
  const byName = new Map(run.workstreams.map((w) => [w.id, w.name]));
  return (
    <div className="pm-board">
      {COLUMNS.map((c) => {
        const items = run.workstreams.filter((w) => c.statuses.includes(w.status));
        return (
          <div key={c.key} className={`pm-col ${c.key} ${items.length ? "" : "empty"}`}>
            <div className="pm-col-head">
              {c.label} <span>{items.length}</span>
            </div>
            {items.map((w) => (
              <button key={w.id} className={`pm-card ${w.status} ${w.id === selected ? "on" : ""}`} onClick={() => onPick(w.id === selected ? undefined : w.id)}>
                <div className="pm-card-name">{w.name}</div>
                <div className="pm-card-tickets">
                  {w.tickets.map((t) => (
                    <code key={t}>{t}</code>
                  ))}
                </div>
                <div className="pm-card-activity">
                  {(w.status === "working" || w.status === "supervising" || w.status === "starting" || w.status === "closing") && <span className="pm-live" />}
                  {w.status === "waiting" && w.after?.length ? `Waits for ${w.after.map((a) => byName.get(a)).join(", ")}` : w.status === "needs-you" ? w.question?.text : (w.activity ?? WS_LABEL[w.status])}
                </div>
                <div className="pm-card-meta">
                  {w.commits ? (
                    <span>
                      {w.commits} commit{w.commits === 1 ? "" : "s"}
                    </span>
                  ) : null}
                  {w.tests && <TestBadge t={w.tests} />}
                  {w.messages > 0 && <span title="Messages from the supervisor">✉ {w.messages}</span>}
                </div>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function TestBadge({ t }: { t: NonNullable<Workstream["tests"]> }) {
  if (t.skipped)
    return (
      <span className="pm-test skip" title={t.skipped}>
        tests –
      </span>
    );
  return (
    <span className={`pm-test ${t.ok ? "ok" : "bad"}`} title={t.command}>
      {t.ok ? "tests ✓" : "tests ✗"}
    </span>
  );
}

/** One workstream up close: answer it, review it, close it. */
function Inspector({ api, run, ws, act, onClose }: { api: Api; run: PuppetRun; ws: Workstream; act: (p: Promise<unknown>) => Promise<unknown>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [backing, setBacking] = useState(false);
  const [showTests, setShowTests] = useState(false);
  const [copied, setCopied] = useState(false);
  const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
  const call = async (action: Parameters<Api["puppetWs"]>[2], body?: Record<string, string>) => {
    setSending(true);
    await act(api.puppetWs(run.id, ws.id, action, body));
    setSending(false);
    setText("");
    setBacking(false);
  };
  const discard = () => confirm(`Discard “${ws.name}”? Its variant and branch are deleted.`) && void call("discard");
  const q = ws.question;
  return (
    <aside className={`pm-inspector ${ws.status}`} aria-label={ws.name}>
      <div className="pm-insp-head">
        <span className={`ws-status ${ws.status}`}>{WS_LABEL[ws.status]}</span>
        <h3>{ws.name}</h3>
        <button className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="pm-insp-tickets">
        {ws.tickets.map((t) => (
          <a key={t} href={byId.get(t)?.url} target="_blank" rel="noreferrer" title={byId.get(t)?.title}>
            <code>{t}</code> {byId.get(t)?.title}
          </a>
        ))}
      </div>
      <div className="pm-insp-branch mono">
        {ws.branch}
        {ws.commits ? ` · ${ws.commits} commit${ws.commits === 1 ? "" : "s"}` : ""}
        {ws.pushedTo ? ` · pushed to ${ws.pushedTo}` : ""}
      </div>
      {ws.activity && ws.status !== "needs-you" && (
        <div className="pm-insp-activity">
          {(ws.status === "working" || ws.status === "supervising" || ws.status === "starting") && <span className="pm-live" />}
          {ws.activity}
        </div>
      )}

      {ws.status === "needs-you" && q && (
        <div className="pm-ask">
          <div className="pm-ask-who">
            <ActorIcon actor={q.kind === "question" ? "supervisor" : "puppetmaster"} />
            {q.kind === "question" ? "The supervisor asks you" : q.kind === "approval" ? "Waiting for your approval" : q.kind === "budget" ? "Over to you" : "Stuck"}
          </div>
          <p>{q.text}</p>
          {q.kind === "approval" ? (
            ws.sessionId && (
              <button className="primary" onClick={() => go.session(ws.sessionId!)}>
                Open its chat to approve
              </button>
            )
          ) : (
            <>
              {q.suggestions && q.suggestions.length > 0 && (
                <div className="pm-suggest">
                  {q.suggestions.map((s) => (
                    <button key={s} className={text === s ? "on" : ""} onClick={() => setText(s)} title={s}>
                      {s.length > 90 ? `${s.slice(0, 90)}…` : s}
                    </button>
                  ))}
                </div>
              )}
              {ws.variantId && (
                <form
                  className="pm-reply"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (text.trim()) void call("reply", { text });
                  }}
                >
                  <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply to the worker…" rows={2} />
                  <button className="primary" disabled={sending || !text.trim()}>
                    Send
                  </button>
                </form>
              )}
              <div className="pm-insp-actions">
                <button className="ghost" disabled={sending} onClick={() => void call("supervise")}>
                  {ws.variantId ? "Supervise again" : "Start it now"}
                </button>
                {q.kind === "budget" && ws.commits ? (
                  <button className="ghost" disabled={sending} onClick={() => void call("approve")}>
                    Approve as it is
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      )}

      {(ws.status === "review" || ws.status === "closed" || ws.status === "closing") && ws.summary && (
        <div className="pm-review">
          <div className="pm-ask-who">
            <ActorIcon actor="supervisor" /> Supervisor's summary
            {ws.tests && <TestBadge t={ws.tests} />}
            {ws.tests?.output && (
              <button className="link" onClick={() => setShowTests(!showTests)}>
                {showTests ? "Hide test output" : "Test output"}
              </button>
            )}
          </div>
          <Markdown text={ws.summary} />
          {showTests && ws.tests?.output && <pre className="pm-test-out">{ws.tests.output}</pre>}
          {ws.files && ws.files.length > 0 && (
            <details className="pm-files">
              <summary>
                {ws.files.length} file{ws.files.length === 1 ? "" : "s"} changed
              </summary>
              <ul>
                {ws.files.map((f) => (
                  <li key={f} className="mono">
                    {f}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {ws.status === "review" && (
        <div className="pm-insp-actions big">
          <button className="primary puppet-go" disabled={sending} onClick={() => void call("approve")}>
            ✓ Approve{run.push ? " & push" : " & close"}
          </button>
          <button className="ghost" disabled={sending} onClick={() => setBacking(!backing)}>
            Send back
          </button>
          <button className="ghost danger" disabled={sending} onClick={discard}>
            Discard
          </button>
        </div>
      )}
      {backing && (
        <form
          className="pm-reply"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void call("send-back", { comment: text });
          }}
        >
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="What should change?" rows={3} autoFocus />
          <button className="primary" disabled={sending || !text.trim()}>
            Send back
          </button>
        </form>
      )}

      {ws.status === "closed" && (
        <div className="pm-insp-actions">
          {ws.prUrl && (
            <a className="button primary" href={ws.prUrl} target="_blank" rel="noreferrer">
              Open PR ↗
            </a>
          )}
          {ws.summary && (
            <button className="ghost" onClick={() => void navigator.clipboard.writeText(ws.summary!).then(() => setCopied(true))}>
              {copied ? "Copied" : "Copy PR description"}
            </button>
          )}
        </div>
      )}

      <div className="pm-insp-links">
        {ws.sessionId && (
          <button className="link" onClick={() => go.session(ws.sessionId!)}>
            Open chat
          </button>
        )}
        {ws.variantId && <a href={`#/v/${encodeURIComponent(ws.variantId)}`}>Variant</a>}
        {!["closed", "discarded", "review", "closing", "cancelled"].includes(ws.status) && (
          <button className="link danger" onClick={discard}>
            Discard
          </button>
        )}
        <span className="pm-budget" title="Times the supervisor checked it, and messages it sent">
          checked {ws.supervisions}× · {ws.messages} message{ws.messages === 1 ? "" : "s"}
        </span>
      </div>
    </aside>
  );
}

const ACTOR_LABEL: Record<PuppetActor, string> = { puppetmaster: "Puppetmaster", analyst: "Analyst", supervisor: "Supervisor", worker: "Worker", you: "You" };

function ActorIcon({ actor }: { actor: PuppetActor }) {
  const p = { viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  return (
    <span className={`pm-actor ${actor}`} title={ACTOR_LABEL[actor]}>
      {actor === "puppetmaster" ? (
        <RagdollIcon size={14} />
      ) : actor === "analyst" ? (
        <svg {...p}>
          <circle cx="10.5" cy="10.5" r="6" />
          <path d="M15 15l5 5" />
        </svg>
      ) : actor === "supervisor" ? (
        <svg {...p}>
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
          <circle cx="12" cy="12" r="2.6" />
        </svg>
      ) : actor === "worker" ? (
        <svg {...p}>
          <path d="M14.5 5.5a4 4 0 0 0-5 5L4 16l4 4 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z" />
        </svg>
      ) : (
        <svg {...p}>
          <circle cx="12" cy="8" r="3.6" />
          <path d="M5 20c1.2-3.6 4-5.4 7-5.4s5.8 1.8 7 5.4" />
        </svg>
      )}
    </span>
  );
}

function Timeline({ run, ws }: { run: PuppetRun; ws?: Workstream }) {
  const [all, setAll] = useState(false);
  const names = new Map(run.workstreams.map((w) => [w.id, w.name]));
  const events = run.log.filter((e) => !ws || e.ws === ws.id).slice().reverse();
  if (!events.length) return null;
  const shown = all ? events : events.slice(0, 12);
  return (
    <section className="pm-timeline">
      <h3>{ws ? `Timeline · ${ws.name}` : "Timeline"}</h3>
      <ol>
        {shown.map((e, i) => (
          <li key={i} className={e.actor}>
            <ActorIcon actor={e.actor} />
            <div>
              <span className="pm-tl-who">{ACTOR_LABEL[e.actor]}</span>
              {e.ws && !ws && <span className="pm-tl-ws">{names.get(e.ws)}</span>}
              <span className="pm-tl-when">{timeAgo(e.at)}</span>
              <div className="pm-tl-text">{e.text}</div>
            </div>
          </li>
        ))}
      </ol>
      {events.length > shown.length && (
        <button className="link" onClick={() => setAll(true)}>
          Show {events.length - shown.length} earlier
        </button>
      )}
    </section>
  );
}
