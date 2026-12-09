import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ACTIVITY_LABEL, stopwatch, type DesktopState, type ApprovalScope, type IslandToast, type PendingApprovalView } from "@agenters/shared";
import { AgentGlyph } from "../components/AgentGlyph";
import { EMPTY_STATE } from "../desktop-bridge";
import { attentionKeys, leadBrand, trackWorking } from "./logic";

// The island pops out for FLASH_MS whenever something new happens (a chat starts working, an agent asks
// for permission or input, a chat finishes), then tucks back into the notch. Hover to bring it back.
const FLASH_MS = 10_000;
const LEAVE_GRACE_MS = 1_500;
const STATUS_ICON: Record<string, string> = { waiting: "?", input: "?", done: "✓", error: "!" };

const q = new URLSearchParams(location.search);
const geometry = { notch: q.get("notch") === "1", menuBar: Number(q.get("menuBar")) || 24, notchWidth: Number(q.get("notchWidth")) || 0 };

/**
 * Notch island. Icon-only wings (agent mark, elapsed timer, one status icon); hover for the list; a
 * permission request expands with Approve / Deny because it needs buttons.
 */
export function Island() {
  const bridge = window.island!;
  const [state, setState] = useState<DesktopState>(EMPTY_STATE);
  const [toast, setToast] = useState<IslandToast | null>(null);
  const [hovering, setHovering] = useState(false);
  const [flashUntil, setFlashUntil] = useState(0);
  const [, setTick] = useState(0);
  const known = useRef(new Set<string>());
  const since = useRef(new Map<string, number>());

  const flash = useCallback(() => setFlashUntil(Date.now() + FLASH_MS), []);

  useEffect(() => {
    bridge.onState((s) => {
      trackWorking(s, since.current);
      const { keys, fresh } = attentionKeys(s, known.current);
      known.current = keys;
      setState(s);
      if (fresh) flash();
    });
    bridge.onToast((t) => (setToast(t), flash()));
  }, [bridge, flash]);

  const now = Date.now();
  const flashing = now < flashUntil;

  // Tuck away when the flash ends (unless the pointer is on it).
  useEffect(() => {
    if (hovering || !flashUntil) return;
    const left = flashUntil - Date.now();
    if (left <= 0) return;
    const t = window.setTimeout(() => (setToast(null), setTick((n) => n + 1)), left);
    return () => window.clearTimeout(t);
  }, [flashUntil, hovering]);

  const working = state.sessions.filter((s) => s.activity === "working");
  const visible = hovering || flashing;

  // Keep the timer ticking while it's on screen.
  useEffect(() => {
    if (!visible || !working.length) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [visible, working.length]);

  // After Approve / Deny / Open the island tucks away at once, even though the pointer is still over it.
  const dismiss = (moreWaiting = 0) => {
    setHovering(false);
    setFlashUntil(0);
    setToast(null);
    bridge.setInteractive(false);
    if (moreWaiting > 0) window.setTimeout(flash, 400); // bring it back for the next request
  };

  const waiting = state.approvals.length + state.sessions.filter((s) => s.activity === "waiting").length;
  const kind = waiting ? "waiting" : toast && flashing ? toast.kind : working.length ? "working" : "";
  const started = working.map((s) => since.current.get(s.id)).filter((x): x is number => !!x);

  const content =
    state.approvals.length && visible ? (
      <Approval a={state.approvals[0]!} more={state.approvals.length - 1} onDecide={(d, scope) => (bridge.decide(state.approvals[0]!.id, d, scope), dismiss(state.approvals.length - 1))} onOpen={() => (bridge.open(state.approvals[0]!.sessionId), dismiss())} />
    ) : hovering ? (
      <List state={state} onOpen={(id) => (bridge.open(id), dismiss())} />
    ) : null;

  const vars = {
    "--h": `${geometry.notch ? geometry.menuBar : 32}px`,
    "--notchw": `${geometry.notchWidth}px`,
    "--menubar": `${geometry.menuBar}px`,
    "--w": `${geometry.notchWidth + 150}px`,
  } as CSSProperties;

  return (
    <div
      className={`island ${geometry.notch ? "" : "no-notch"} ${content ? "expanded" : ""} ${visible ? "" : "hidden"}`}
      style={vars}
      role="status"
      aria-live="polite"
      // Only capture the mouse while it's over the island; elsewhere clicks fall through to the menu bar.
      onMouseEnter={() => (setHovering(true), bridge.setInteractive(true))}
      onMouseLeave={() => {
        setHovering(false);
        if (Date.now() < flashUntil) setFlashUntil((f) => Math.max(f, Date.now() + LEAVE_GRACE_MS));
        bridge.setInteractive(false);
      }}
    >
      <div className="wings" onClick={() => (bridge.open(toast?.sessionId), dismiss())}>
        <div className="wing left">
          <AgentGlyph brand={leadBrand(state)} size={18} active={working.length > 0 || waiting > 0} motion={working.length ? "spin" : undefined} />
          <span className="timer" title={working.length > 1 ? `${working.length} chats working` : ""}>
            {started.length ? stopwatch(now - Math.min(...started)) : ""}
          </span>
        </div>
        <div className="notch-gap" />
        <div className="wing right">
          <span className={`status ${kind}`} data-n={working.length > 1 ? String(working.length) : ""}>
            {STATUS_ICON[kind] ?? ""}
          </span>
        </div>
      </div>
      <div className="body">{content}</div>
    </div>
  );
}

function Approval({ a, more, onDecide, onOpen }: { a: PendingApprovalView; more: number; onDecide: (d: "allow" | "deny", scope?: ApprovalScope) => void; onOpen: () => void }) {
  return (
    <div className="approval">
      <div className="head">
        <div className="icon">!</div>
        <div className="grow">
          <div className="title">{a.title}</div>
          <div className="detail">{a.project}</div>
        </div>
      </div>
      <div className="cmd mono" title={a.detail}>
        {a.detail}
      </div>
      {a.asks ? (
        <div className="actions">
          <button className="allow" onClick={onOpen}>
            Answer
          </button>
        </div>
      ) : (
        <div className="actions">
          <button className="allow" onClick={() => onDecide("allow")}>
            Approve
          </button>
          <button className="deny" onClick={() => onDecide("deny")}>
            Deny
          </button>
          <button className="open" onClick={onOpen}>
            Open
          </button>
        </div>
      )}
      {!a.asks && a.canRemember && (
        <div className="actions remember">
          {a.tool && (
            <button onClick={() => onDecide("allow", "tool")} title={`Allow ${a.tool} without asking for the rest of this chat`}>
              Always allow {a.tool}
            </button>
          )}
          <button onClick={() => onDecide("allow", "all")} title="Allow every tool without asking for the rest of this chat">
            Allow everything
          </button>
        </div>
      )}
      {more > 0 && <div className="more">+{more} more waiting</div>}
    </div>
  );
}

function List({ state, onOpen }: { state: DesktopState; onOpen: (id?: string) => void }) {
  if (!state.sessions.length)
    return (
      <button className="empty" onClick={() => onOpen()}>
        No active chats. Click to open Agenters.
      </button>
    );
  return (
    <div className="list">
      {state.sessions.slice(0, 5).map((s) => (
        <button key={s.id} className="row" title={s.name} onClick={() => onOpen(s.id)}>
          <span className={`dot ${s.activity}`} />
          <span className="text">
            <span className="title">{s.name}</span>
            <span className="sub">
              {s.project} · <span className={`state-${s.activity}`}>{ACTIVITY_LABEL[s.activity].toLowerCase()}</span>
            </span>
          </span>
        </button>
      ))}
      {state.sessions.length > 5 && <div className="more">+{state.sessions.length - 5} more</div>}
    </div>
  );
}
