import { useEffect, useRef, useState } from "react";
import type { AgentShell, Api, ChatShells } from "../api";
import { AgentMark } from "../agents";
import { useProjectName } from "../projectNames";
import { go } from "../routes";

/** Every terminal escape (colours, cursor moves), so a tail reads as plain text. */
const stripEscapes = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r(?!\n)/g, "");

export const uptime = (sec: number) =>
  sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m` : sec < 86400 ? `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m` : `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;

const TerminalIcon = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true">
    <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <path d="M6 8l2.5 2L6 12M10.5 12.5h3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Re-run `load` every `ms` while `on`, and once right away. */
function usePoll(load: () => void, ms: number, on = true, deps: unknown[] = []) {
  useEffect(() => {
    if (!on) return;
    load();
    const t = window.setInterval(load, ms);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, ms, ...deps]);
}

/**
 * The chat's running shells, under the "/" in the chat's top-left corner: a terminal icon with a count. Hover
 * (or click to pin) for a floating panel listing each shell (command, uptime, ports, CPU, memory) with a live tail of its
 * output and a Stop button. Hidden while the chat has none.
 */
export function ShellsButton({ api, sessionId }: { api: Api; sessionId: string }) {
  const [shells, setShells] = useState<AgentShell[]>([]);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef<number>();
  usePoll(() => void api.shells(sessionId).then(setShells, () => {}), open ? 3000 : 8000, true, [sessionId, open]);
  useEffect(() => {
    if (!shells.length) (setOpen(false), setPinned(false));
  }, [shells.length]);
  if (!shells.length) return null;

  const show = () => (window.clearTimeout(closeTimer.current), setOpen(true));
  const hide = () => !pinned && (closeTimer.current = window.setTimeout(() => setOpen(false), 250));
  const label = `${shells.length} shell${shells.length === 1 ? "" : "s"} running`;
  return (
    <span className="shells" onMouseEnter={show} onMouseLeave={hide}>
      <button type="button" className={`shells-btn ${pinned ? "on" : ""}`} title={label} aria-label={label} aria-expanded={open} onClick={() => (setPinned(!pinned), setOpen(!pinned))}>
        <TerminalIcon />
        <span className="shells-count">{shells.length}</span>
      </button>
      {open && <ShellsPanel api={api} sessionId={sessionId} shells={shells} onClose={() => (setPinned(false), setOpen(false))} onChanged={() => void api.shells(sessionId).then(setShells, () => {})} />}
    </span>
  );
}

function ShellsPanel({ api, sessionId, shells, onClose, onChanged }: { api: Api; sessionId: string; shells: AgentShell[]; onClose: () => void; onChanged: () => void }) {
  const [pick, setPick] = useState<number | null>(null);
  const current = shells.find((s) => s.pid === pick) ?? shells.find((s) => s.output) ?? shells[0]!;
  return (
    <div className="shells-panel" role="dialog" aria-label="Running shells">
      <div className="shells-head">
        <strong>Running shells</strong>
        <button type="button" className="ghost small" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <ul className="shells-list">
        {shells.map((s) => (
          <li key={s.pid} className={s.pid === current.pid ? "on" : ""}>
            <button type="button" className="shell-row" onClick={() => setPick(s.pid)}>
              <code className="shell-cmd">{s.command}</code>
              <span className="shell-meta">
                {uptime(s.runningSec)} · {s.cpu}% CPU · {s.memMb} MB{s.processes > 1 ? ` · ${s.processes} processes` : ""}
                {!s.background && " · running now"}
                {s.detached && " · on its own"}
              </span>
            </button>
            <span className="shell-actions">
              {s.ports.map((p) => (
                <a key={p} className="shell-port" href={`http://localhost:${p}`} target="_blank" rel="noreferrer" title={`Open localhost:${p}`}>
                  :{p}
                </a>
              ))}
              <StopButton api={api} sessionId={sessionId} shell={s} onStopped={onChanged} />
            </span>
          </li>
        ))}
      </ul>
      <ShellTail api={api} sessionId={sessionId} shell={current} />
    </div>
  );
}

function StopButton({ api, sessionId, shell, onStopped }: { api: Api; sessionId: string; shell: AgentShell; onStopped: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirm)
    return (
      <button type="button" className="ghost small" onClick={() => setConfirm(true)} title="Stop this shell and everything it started">
        Stop
      </button>
    );
  return (
    <button
      type="button"
      className="ghost danger small"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void api.stopShell(sessionId, shell.pid, !!shell.detached).finally(() => (setBusy(false), setConfirm(false), window.setTimeout(onStopped, 600)));
      }}
      onMouseLeave={() => !busy && setConfirm(false)}
      title={shell.detached ? "It runs in this project, but it may not be the agent's (you might have started it). Click to stop it anyway." : undefined}
    >
      {busy ? "Stopping…" : shell.detached ? "Might not be the agent's. Stop anyway?" : "Stop it?"}
    </button>
  );
}

/** The last lines of a shell's output, refreshed while shown; follows the end unless you scroll up. */
function ShellTail({ api, sessionId, shell }: { api: Api; sessionId: string; shell: AgentShell }) {
  const [text, setText] = useState<string | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  usePoll(() => void api.shellTail(sessionId, shell.pid).then((r) => setText(r.text === null ? null : stripEscapes(r.text)), () => setText(null)), 1500, !!shell.output, [sessionId, shell.pid]);
  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  if (!shell.output)
    return (
      <p className="shell-tail-empty muted small">
        {shell.detached
          ? "Started from this chat, then left running on its own after the command that started it returned. Its output isn't saved anywhere Agenters can read."
          : shell.outputGone ? "Its output file was deleted while it still runs, so there's nothing to show." : shell.background ? "No output file." : "Running in the foreground: its output shows in the chat when it finishes."}
      </p>
    );
  return (
    <pre
      ref={box}
      className="shell-tail"
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {text ?? "…"}
    </pre>
  );
}

/** For the Agenters tab: every live chat's running shells, to spot the forgotten dev server. */
export function RunningShells({ api }: { api: Api }) {
  const [chats, setChats] = useState<ChatShells[]>([]);
  const projectName = useProjectName();
  usePoll(() => void api.allShells().then(setChats, () => {}), 10_000);
  const total = chats.reduce((a, c) => a + c.shells.length, 0);
  return (
    <>
      <div className="hub-section">
        <h3>
          Running shells{total > 0 && <span className="count">{total}</span>}
        </h3>
      </div>
      {total === 0 ? (
        <p className="muted small hub-empty">No agent has a shell running.</p>
      ) : (
        <ul className="sessions">
          {chats.flatMap((c) =>
            c.shells.map((s) => (
              <li key={`${c.session.id}:${s.pid}`}>
                <button className="session-row hub-row" onClick={() => go.session(c.session.id)} title={`${c.session.name ?? "Untitled chat"}: open the chat (its shells are by the message box)`}>
                  <AgentMark agent={c.session.agent} activity="terminal" size={18} />
                  <span className="hub-text">
                    <code className="name shell-cmd">{s.command}</code>
                    <span className="muted small">
                      {c.session.project_dir ? projectName(c.session.project_dir) : "No project"} · {uptime(s.runningSec)}
                      {s.ports.length > 0 && ` · :${s.ports.join(", :")}`}
                    </span>
                  </span>
                </button>
              </li>
            )),
          )}
        </ul>
      )}
    </>
  );
}
