import { useEffect, useState } from "react";
import type { Api, ChatMessage, ChatModel, ChatTodo, ChatUsage } from "../api";
import { stored } from "../storage";

const modelCache = new Map<string, Promise<ChatModel[]>>();

/**
 * The chat's model and effort: what the running chat uses, else what was last picked for this chat, else the
 * agent's default. Sent with every message; the daemon switches (or restarts the run) when it changes.
 */
export function useChatModel(api: Api, agent: string, sessionId: string, running?: { model?: string; effort?: string }) {
  const key = `agenters.chat.model.${sessionId}`;
  const [models, setModels] = useState<ChatModel[]>([]);
  const [choice, setChoice] = useState<{ model?: string; effort?: string }>(() => {
    try {
      return JSON.parse(stored.get(key) ?? "{}") as { model?: string; effort?: string };
    } catch {
      return {};
    }
  });
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    // A failed or empty answer isn't kept: try again a few times (the daemon may still be starting).
    const load = (tries: number) => {
      if (!modelCache.has(agent)) modelCache.set(agent, api.models(agent).catch(() => []));
      void modelCache.get(agent)!.then((m) => {
        if (!live) return;
        setModels(m);
        if (!m.length) {
          modelCache.delete(agent);
          if (tries < 3) timer = window.setTimeout(() => load(tries + 1), 2000 * (tries + 1));
        }
      });
    };
    load(0);
    return () => void ((live = false), window.clearTimeout(timer));
  }, [api, agent]);
  useEffect(() => {
    if (running?.model) setChoice({ model: running.model, effort: running.effort });
  }, [running?.model, running?.effort]);
  const change = (model: string, effort: string | undefined) => {
    setChoice({ model, effort });
    stored.set(key, JSON.stringify({ model, effort }));
  };
  return { models, model: choice.model ?? models[0]?.id ?? "default", effort: choice.effort, change, chosen: choice.model !== undefined };
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** How full the context is (a ring and a percent), what the chat cost, and Compact to free up room. */
export function ContextMeter({ usage, busy, onCompact }: { usage: ChatUsage; busy: boolean; onCompact?: () => void }) {
  const { contextTokens: used, contextWindow: max, costUsd } = usage;
  if (!used && costUsd === undefined) return null;
  const pct = used && max ? Math.min(100, Math.round((used / max) * 100)) : undefined;
  const level = pct === undefined ? "" : pct >= 85 ? "full" : pct >= 65 ? "high" : "";
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <span className={`ctx-meter ${level}`}>
      {used !== undefined && (
        <span className="ctx-used" title={`${used.toLocaleString()} tokens in context${max ? ` of ${max.toLocaleString()}` : ""}${pct !== undefined && pct >= 85 ? ". Nearly full: compact to keep going." : ""}`}>
          {pct !== undefined && (
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r={r} className="ctx-track" />
              <circle cx="9" cy="9" r={r} className="ctx-fill" strokeDasharray={`${(c * pct) / 100} ${c}`} transform="rotate(-90 9 9)" />
            </svg>
          )}
          {pct !== undefined ? `${pct}% context` : `${fmtTokens(used)} tokens`}
        </span>
      )}
      {costUsd !== undefined && costUsd > 0 && (
        <span className="ctx-cost" title="What this chat has cost since Agenters started or resumed it (as the agent reports it)">
          ${costUsd < 0.01 ? costUsd.toFixed(3) : costUsd.toFixed(2)}
        </span>
      )}
      {onCompact && used !== undefined && (
        <button type="button" className="ghost small" disabled={busy} onClick={onCompact} title={busy ? "Wait for the turn to end" : "Summarize the conversation so far to free up context"}>
          Compact
        </button>
      )}
    </span>
  );
}

/** Claude's TodoWrite list, from the latest call in the transcript (for chats Agenters isn't running now). */
export function todosFromTranscript(messages: ChatMessage[]): ChatTodo[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.sidechain) continue;
    for (let j = m.blocks.length - 1; j >= 0; j--) {
      const b = m.blocks[j]!;
      if (b.type !== "tool_use" || b.name !== "TodoWrite") continue;
      const list = (b.input as { todos?: { content?: unknown; status?: unknown }[] } | undefined)?.todos ?? [];
      return list.flatMap((t) => (typeof t.content === "string" ? [{ text: t.content, status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending" } as ChatTodo] : []));
    }
  }
  return [];
}

/** The agent's task list above the message box: "Tasks 2/5" with the current one, open for all. Hidden when all are done. */
export function TodoPanel({ todos }: { todos: ChatTodo[] }) {
  const [open, setOpen] = useState(false);
  const done = todos.filter((t) => t.status === "completed").length;
  if (!todos.length || done === todos.length) return null;
  const current = todos.find((t) => t.status === "in_progress") ?? todos.find((t) => t.status === "pending");
  return (
    <div className={`todo-panel ${open ? "open" : ""}`}>
      <button type="button" className="todo-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="todo-count">
          Tasks {done}/{todos.length}
        </span>
        {current && !open && <span className="todo-current">{current.text}</span>}
        <span className="todo-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open && (
        <ul className="todo-list">
          {todos.map((t, i) => (
            <li key={i} className={t.status}>
              <span className="todo-box" aria-hidden="true">
                {t.status === "completed" ? "✓" : t.status === "in_progress" ? "●" : ""}
              </span>
              <span className="sr-only">{t.status.replace("_", " ")}: </span>
              {t.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A command run with "!", in Claude Code's own transcript format (so it renders as a shell card and the agent reads it the same way). */
export function shellBlockText(command: string, r?: { stdout: string; stderr: string; code: number | null; timedOut: boolean; stopped?: boolean }) {
  if (!r) return `<bash-input>${command}</bash-input>`;
  const err = r.stderr + (r.stopped ? "\n(stopped by the user)" : r.timedOut ? "\n(stopped after an hour)" : r.code ? `\n(exit code ${r.code})` : "");
  return `<bash-input>${command}</bash-input>\n<bash-stdout>${r.stdout.trimEnd()}</bash-stdout><bash-stderr>${err.trim()}</bash-stderr>`;
}

/** A message's own words, and the "!" commands whose output was sent after them. */
export function splitShellContext(text: string): { words: string; commands: string[] } {
  const [words, ...blocks] = text.split(/\n\n(?=<bash-input>)/);
  return { words: words ?? "", commands: blocks.map((b) => /<bash-input>([\s\S]*?)<\/bash-input>/.exec(b)?.[1]?.trim() ?? "") };
}
