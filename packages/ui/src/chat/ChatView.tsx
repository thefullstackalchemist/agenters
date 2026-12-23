import { ShellsButton } from "./Shells";
import { ModeButton, ModelButton } from "./RailButtons";
import { RunningCommand } from "./RunningCommand";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ApiError, type Api, type Approval, type BangRun, type ChatMessage, type ChatTodo, type ChatUsage, type QueuedMessage, type Session } from "../api";
import { ContextMeter, TodoPanel, shellBlockText, splitShellContext, todosFromTranscript, useChatModel } from "./ChatExtras";
import { useAgents } from "../agents";
import { Markdown } from "../markdown";
import { shortPath } from "../format";
import type { ImageAttachment } from "../images";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import { mergeMessages } from "./model";
import { SlashButton, slashItems } from "./SlashMenu";
import { Transcript } from "./Transcript";
import { ImageLoader } from "./Images";
import { Working } from "./Working";
import { go } from "../routes";

interface Props {
  api: Api;
  session: Session;
  onSessionChange: () => void;
}

export function ChatView({ api, session, onSessionChange }: Props) {
  const agents = useAgents();
  const agent = agents.get(session.agent);
  const brand = agents.brand(session.agent);
  const [transcript, setTranscript] = useState<ChatMessage[] | null>(null);
  const [liveMsgs, setLiveMsgs] = useState<ChatMessage[]>([]);
  const [streamText, setStreamText] = useState("");
  const [busy, setBusy] = useState(!!session.chat?.busy);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stderr, setStderr] = useState("");
  const [confirmTakeover, setConfirmTakeover] = useState(false);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | undefined>();
  const [queue, setQueue] = useState<QueuedMessage[]>(session.chat?.queue ?? []);
  useEffect(() => setQueue(session.chat?.queue ?? []), [session.chat?.queue]);
  const bottom = useRef<HTMLDivElement>(null);
  const loadImage = useCallback((ref: string) => api.image(session.id, ref), [api, session.id]);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const asksRef = useRef<HTMLDivElement>(null);
  const seenAsks = useRef(new Set<string>());
  const slash = useMemo(() => slashItems(agent?.commands, agent?.commandCatalog), [agent]);
  const modes = agent?.modes ?? [];
  const [mode, setMode] = useState(session.chat?.mode ?? modes[0]?.id ?? "default");
  useEffect(() => void (session.chat?.mode && setMode(session.chat.mode)), [session.chat?.mode]);
  const chosen = useChatModel(api, session.agent, session.id, session.chat);
  const [usage, setUsage] = useState<ChatUsage>(session.chat?.usage ?? {});
  useEffect(() => setUsage(session.chat?.usage ?? {}), [session.chat?.usage]);
  const [liveTodos, setLiveTodos] = useState<ChatTodo[] | undefined>(session.chat?.todos?.length ? session.chat.todos : undefined);
  // Command outputs from "!" waiting to go to the agent with the next message (as in Claude Code's bash mode).
  const [shellContext, setShellContext] = useState<string[]>([]);
  // "!" commands running (or finished, until their output is taken into the conversation and the next message).
  const [runs, setRuns] = useState<BangRun[]>([]);
  const taken = useRef(new Set<string>());
  useEffect(() => {
    api.runs(session.id).then(setRuns, () => {});
  }, [api, session.id]);
  useEffect(() => {
    for (const r of runs) {
      if (!r.result || taken.current.has(r.id)) continue;
      taken.current.add(r.id);
      const block = shellBlockText(r.command, r.result);
      addLocal(block);
      setShellContext((c) => [...c, block]);
      setRuns((l) => l.filter((x) => x.id !== r.id));
      void api.forgetRun(session.id, r.id).catch(() => {});
    }
  }, [runs, api, session.id]);
  const changeMode = (id: string) => {
    setMode(id);
    api.setChatMode(session.id, id).catch((e: Error) => setError(e.message));
  };

  const load = useCallback(() => {
    api.transcript(session.id).then((m) => setTranscript(m ?? []), (e: Error) => setError(e.message));
  }, [api, session.id]);

  useEffect(() => {
    load();
    api.approvals(session.id).then(setApprovals, () => {});
  }, [api, session.id, load]);

  useEffect(() => setBusy(!!session.chat?.busy), [session.chat?.busy]);

  // Live updates for this session.
  useEffect(() => {
    let refetch: number | undefined;
    return api.subscribe((type, data) => {
      const d = data as { sessionId?: string; event?: { type: string; [k: string]: unknown } } & Approval;
      if (type === "chat" && d.sessionId === session.id && d.event) {
        const ev = d.event;
        if (ev.type === "mode") {
          // What the agent reports is the truth (it changes mode itself, e.g. on leaving plan mode).
          if (typeof ev.mode === "string") setMode(ev.mode);
          if (ev.error) setError(`Couldn't switch mode: ${String(ev.error)}`);
        } else if (ev.type === "delta") {
          // Working with no message from you (e.g. a background task finished): busy, so what you send waits its turn.
          setBusy(true);
          setStreamText((t) => t + String(ev.text ?? ""));
        } else if (ev.type === "message") {
          const m = ev.message as ChatMessage;
          if (m.role === "assistant") setBusy(true);
          setLiveMsgs((list) => (list.some((x) => x.id === m.id) ? list : [...list, m]));
          if (m.role === "assistant" && m.blocks.some((b) => b.type === "text")) setStreamText("");
        } else if (ev.type === "user_sent") {
          setBusy(true);
          // A queued message just went to the agent: show it in the conversation now.
          if (typeof ev.queuedId === "string") {
            const images = Number(ev.images) || 0;
            const text = `${String(ev.text ?? "")}${images ? `\n\n(${images} image${images === 1 ? "" : "s"})` : ""}`;
            setLiveMsgs((l) => [...l, { id: `queued-${ev.queuedId}`, role: "user", ts: new Date().toISOString(), blocks: [{ type: "text", text }] }]);
          }
        } else if (ev.type === "queue") {
          setQueue((ev.queue as QueuedMessage[]) ?? []);
          const dropped = (ev.dropped as string[] | undefined) ?? [];
          if (dropped.length) {
            setPrefill({ text: dropped.join("\n\n"), n: Date.now() });
            setError(`The agent stopped before your queued message${dropped.length === 1 ? " was" : "s were"} sent. ${dropped.length === 1 ? "It's" : "They're"} back in the message box.`);
          }
        }
        else if (ev.type === "turn_end" || ev.type === "exit") {
          setBusy(false);
          setStreamText("");
          if (ev.type === "turn_end" && ev.ok === false && ev.error) setError(String(ev.error));
          window.clearTimeout(refetch);
          refetch = window.setTimeout(load, 400); // the transcript is written asynchronously
          onSessionChange();
        } else if (ev.type === "usage") {
          const u = ev.usage as ChatUsage;
          setUsage((x) => ({ ...x, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)) }));
        } else if (ev.type === "todos") setLiveTodos(ev.todos as ChatTodo[]);
        else if (ev.type === "stderr") setStderr((s) => (s + String(ev.text ?? "")).slice(-2000));
      }
      if (type === "bang" && d.sessionId === session.id) {
        const b = data as { run?: BangRun; id?: string; output?: string };
        if (b.run) setRuns((l) => [...l.filter((x) => x.id !== b.run!.id), b.run!]);
        else if (b.id && b.output) setRuns((l) => l.map((x) => (x.id === b.id ? { ...x, log: (x.log + b.output).slice(-64_000) } : x)));
      }
      if (type === "approval.pending" && d.sessionId === session.id) setApprovals((a) => [...a.filter((x) => x.id !== d.id), d]);
      if ((type === "approval.resolved" || type === "approval.expired") && d.sessionId === session.id) setApprovals((a) => a.filter((x) => x.id !== d.id));
    });
  }, [api, session.id, load, onSessionChange]);

  const messages = useMemo(() => mergeMessages(transcript ?? [], liveMsgs), [transcript, liveMsgs]);
  const todos = useMemo(() => liveTodos ?? todosFromTranscript(messages), [liveTodos, messages]);
  // After a turn: what it changed in the project, with a way to review (and undo) it in the Changes tab.
  const [review, setReview] = useState<{ files: number; add: number; del: number } | null>(null);
  useEffect(() => {
    if (busy) return void setReview(null);
    let live = true;
    api.changes(session.id, "turn", true).then(
      (d) => live && setReview(d.available && d.files.length ? { files: d.files.length + d.more, add: d.files.reduce((n, f) => n + f.add, 0), del: d.files.reduce((n, f) => n + f.del, 0) } : null),
      () => {},
    );
    return () => void (live = false);
  }, [api, session.id, busy, session.activity, session.last_seen]);
  const findFiles = useCallback((q: string) => api.files(session.id, q), [api, session.id]);
  const compact = () => {
    setError(null);
    api.compact(session.id).then(() => setBusy(true), (e: Error) => setError(e.message));
  };

  useEffect(() => {
    if (stick.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, streamText, approvals.length, runs]);

  // A new question or approval needs the user: bring it into view even if they had scrolled up.
  useEffect(() => {
    const fresh = approvals.some((a) => !seenAsks.current.has(a.id));
    approvals.forEach((a) => seenAsks.current.add(a.id));
    if (!fresh) return;
    stick.current = true;
    asksRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [approvals]);

  const addLocal = (text: string) => setLiveMsgs((l) => [...l, { id: `local-${Date.now()}-${l.length}`, role: "user", ts: new Date().toISOString(), blocks: [{ type: "text", text }] }]);

  /** "!command": run it in the chat's folder now; its output goes to the agent with the next message. */
  async function runBang(command: string) {
    try {
      const run = await api.runCommand(session.id, command);
      setRuns((l) => (l.some((x) => x.id === run.id) ? l : [...l, run]));
      stick.current = true;
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function send(typed: string, images: ImageAttachment[]) {
    setError(null);
    setStderr("");
    if (typed.startsWith("!") && typed.length > 1 && !images.length) return runBang(typed.slice(1).trim());
    // Your words first, then the "!" outputs (shown as a chip; each was shown in full when it ran).
    const text = shellContext.length ? `${typed}\n\n${shellContext.join("\n\n")}` : typed;
    const { model: pickedModel, effort } = chosen.chosen ? chosen : { model: undefined, effort: undefined };
    // While the agent works, the message waits in the queue (shown above the message box) until the turn ends.
    if (busy) {
      await api.chat({ sessionId: session.id, text, images: images.map((i) => ({ mediaType: i.mediaType, data: i.data })), mode, model: pickedModel, effort }).catch((e: Error) => {
        setError(e.message);
        throw e;
      });
      setShellContext([]);
      return;
    }
    const id = `local-${Date.now()}`;
    const local: ChatMessage = {
      id,
      role: "user",
      ts: new Date().toISOString(),
      blocks: [...images.map((i) => ({ type: "image" as const, src: i.preview })), ...(text ? [{ type: "text" as const, text }] : [])],
    };
    setLiveMsgs((l) => [...l, local]);
    setBusy(true);
    stick.current = true;
    try {
      await api.chat({ sessionId: session.id, text, images: images.map((i) => ({ mediaType: i.mediaType, data: i.data })), mode, model: pickedModel, effort });
      setShellContext([]);
      onSessionChange();
    } catch (e) {
      setBusy(false);
      setLiveMsgs((l) => l.filter((x) => x.id !== id));
      if (e instanceof ApiError && e.status === 409) setConfirmTakeover(true);
      setError((e as Error).message);
      throw e;
    }
  }

  async function takeOver() {
    setError(null);
    try {
      await api.takeover(session.id);
      setConfirmTakeover(false);
      onSessionChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const liveInTerminal = !!session.live && !session.chat?.active;

  return (
    <div className="chat" style={{ "--agent-color": brand.color } as CSSProperties}>
      {/* The chat's left column: "/" commands, then the shells its agent has running, then its model. */}
      <div className="chat-rail">
      {(session.canChat || liveInTerminal) && (
        <SlashButton
          items={slash}
          note={liveInTerminal ? "This chat is open in a terminal. Pick a command to continue it here." : undefined}
          onPick={(it) => {
            setPrefill({ text: `/${it.name} `, n: Date.now() });
            if (liveInTerminal) setConfirmTakeover(true);
          }}
        />
      )}
      <ShellsButton api={api} sessionId={session.id} />
      {session.canChat && !liveInTerminal && <ModelButton models={chosen.models} value={chosen.model} effort={chosen.effort} onChange={chosen.change} />}
      {session.canChat && !liveInTerminal && <ModeButton modes={modes} value={mode} onChange={changeMode} />}
      </div>
      <div
        className="chat-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          setAtBottom(stick.current);
        }}
      >
        {transcript === null ? (
          <div className="empty">Loading conversation…</div>
        ) : messages.length === 0 ? (
          <div className="empty">No messages yet.</div>
        ) : (
          <ImageLoader.Provider value={loadImage}>
            <Transcript messages={messages} busy={busy} />
          </ImageLoader.Provider>
        )}
        {streamText && (
          <div className="msg assistant">
            <Markdown text={streamText} />
            <span className="caret" />
          </div>
        )}
        {runs.filter((r) => !r.result).map((r) => (
          <RunningCommand key={r.id} run={r} onStop={() => void api.stopRun(session.id, r.id).catch((e: Error) => setError(e.message))} />
        ))}
        {busy && !streamText && <Working brand={brand} waiting={approvals.length > 0} />}
        <div ref={asksRef} className="chat-asks">
          {approvals.map((a) => (
            <ApprovalCard key={a.id} a={a} api={api} />
          ))}
        </div>
        {error && <div className="chat-error">{error}</div>}
        {stderr && !busy && <pre className="chat-stderr">{stderr}</pre>}
        {approvals.length > 0 && !atBottom && (
          <button type="button" className="jump-ask" onClick={() => asksRef.current?.scrollIntoView({ block: "end", behavior: "smooth" })}>
            {approvals.some((a) => a.ask) ? "Waiting for your answer" : "Waiting for your approval"} ↓
          </button>
        )}
        <div ref={bottom} />
      </div>

      {liveInTerminal ? (
        <TerminalBanner pid={session.live!.pid} confirming={confirmTakeover} onConfirm={setConfirmTakeover} onTakeOver={takeOver} />
      ) : session.canChat ? (
        <>
        <div className="chat-status">
          <TodoPanel todos={todos} />
          {review && (
            <button type="button" className="review-btn" onClick={() => go.session(session.id, "changes")} title="See what the last turn changed, and undo any of it">
              Review changes · {review.files} file{review.files === 1 ? "" : "s"} <span className="add">+{review.add}</span> <span className="del">−{review.del}</span>
            </button>
          )}
          <ContextMeter usage={usage} busy={busy} onCompact={session.chat?.active ? compact : undefined} />
        </div>
        {shellContext.length > 0 && (
          <div className="shell-pending">
            Output of {shellContext.length} command{shellContext.length === 1 ? "" : "s"} goes with your next message.
            <button type="button" className="ghost small" onClick={() => setShellContext([])}>
              Don't send
            </button>
          </div>
        )}
        {queue.length > 0 && <QueueStrip queue={queue} onRemove={(q) => api.unqueue(session.id, q.id).catch((e: Error) => setError(e.message))} onNow={(q) => api.sendQueuedNow(session.id, q.id).catch((e: Error) => setError(e.message))} />}
        <Composer
          busy={busy}
          onSend={send}
          onStop={() => api.interrupt(session.id)}
          placeholder={`Message ${brand.displayName} in ${shortPath(session.cwd)} · / commands · @ files · ! run`}
          slash={slash}
          prefill={prefill}
          draftKey={session.id}
          mode={{ modes, value: mode, onChange: changeMode, picker: false }}
          findFiles={findFiles}
        />
        </>
      ) : (
        <div className="terminal-banner muted">This conversation can't be continued from Agenters.</div>
      )}
    </div>
  );
}

/** Messages sent while the agent works: each waits for the turn to end; drop it, or send it now (stops the turn). */
function QueueStrip({ queue, onRemove, onNow }: { queue: QueuedMessage[]; onRemove: (q: QueuedMessage) => void; onNow: (q: QueuedMessage) => void }) {
  return (
    <ul className="queue-strip" aria-label="Queued messages">
      {queue.map((q, i) => (
        <li key={q.id}>
          <span className="queue-tag">{i === 0 ? "Next" : `Queued ${i + 1}`}</span>
          <span className="queue-text" title={q.text}>
            {splitShellContext(q.text).words || "(image)"}
            {splitShellContext(q.text).commands.length > 0 && <span className="muted"> + output of {splitShellContext(q.text).commands.map((c) => `!${c}`).join(", ")}</span>}
            {q.images > 0 && q.text && <span className="muted"> · {q.images} image{q.images === 1 ? "" : "s"}</span>}
          </span>
          <button type="button" className="ghost small" onClick={() => onNow(q)} title="Stop the current turn and send this now">
            Send now
          </button>
          <button type="button" className="ghost small" onClick={() => onRemove(q)} aria-label="Remove from queue" title="Remove from queue">
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

/** "This chat is open in a terminal" with the "Continue here" (take over) flow. */
function TerminalBanner({ pid, confirming, onConfirm, onTakeOver }: { pid: number; confirming: boolean; onConfirm: (v: boolean) => void; onTakeOver: () => void }) {
  return (
    <div className="terminal-banner">
      <div>
        <strong>This chat is open in a terminal</strong> (pid {pid}). You're watching it live; to type here, Agenters must close the terminal copy first.
      </div>
      {confirming ? (
        <div className="banner-actions">
          <span>Close the terminal session and continue here? Anything half-typed there is lost.</span>
          <button className="primary" onClick={onTakeOver}>
            Close it &amp; continue here
          </button>
          <button className="ghost" onClick={() => onConfirm(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="primary" onClick={() => onConfirm(true)}>
          Continue here
        </button>
      )}
    </div>
  );
}
