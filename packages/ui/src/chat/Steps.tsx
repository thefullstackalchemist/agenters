import { useState } from "react";
import { DiffView, changesFromToolUse, diffStats } from "../diff";
import { stepsSentence, toolLabel, toolSummary, type ToolResult, type ToolUse } from "./model";
import { ImageStrip } from "./Images";

/** "+12 −3" totals for tool calls that edit files. */
function editStats(tools: ToolUse[]) {
  const acc = { add: 0, del: 0 };
  for (const t of tools)
    for (const c of changesFromToolUse(t.id, t.name, t.input ?? {})) {
      const s = diffStats(c.before, c.after);
      acc.add += s.add;
      acc.del += s.del;
    }
  return acc;
}

function EditStats({ add, del }: { add: number; del: number }) {
  return (
    <span className="tool-stats">
      <span className="add">+{add}</span> <span className="del">−{del}</span>
    </span>
  );
}

/** Folded tool calls as one sentence ("Read 2 files, ran 1 shell command"), with failures, edit stats and any images the tools returned; expands to the tool cards. */
export function Steps({ tools, thinking, results, live }: { tools: ToolUse[]; thinking: string[]; results: Map<string, ToolResult>; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return <>{thinking.map((t, i) => <Thinking key={i} text={t} />)}</>;
  const failed = tools.filter((t) => results.get(t.id)?.isError).length;
  const pending = tools.filter((t) => !results.has(t.id));
  const stats = editStats(tools);
  const running = live && pending.length > 0;
  const current = running ? pending[pending.length - 1] : undefined;
  const state = running ? "running" : failed ? "error" : "ok";
  // What the tools showed (screenshots, rendered frames): visible without opening the steps, as in Claude Code.
  const images = tools.flatMap((t) => results.get(t.id)?.images ?? []);
  return (
    <div className={`steps ${state} ${open ? "open" : ""}`}>
      <button className="steps-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="chev">{open ? "▾" : "▸"}</span>
        <span className={`tool-state ${state}`} aria-hidden="true" />
        <span className="steps-sentence" title={`${tools.length} ${tools.length === 1 ? "step" : "steps"}`}>
          {stepsSentence(tools)
            .split(/(\d+)/)
            .map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p))}
        </span>
        {failed > 0 && <span className="steps-failed">{failed} failed</span>}
        {(stats.add > 0 || stats.del > 0) && <EditStats {...stats} />}
      </button>
      {current && !open && (
        <div className="steps-now">
          <span className="tool-name">{toolLabel(current.name)}</span> <span className="tool-summary">{toolSummary(current)}</span>
        </div>
      )}
      {!open && images.length > 0 && <ImageStrip images={images} className="steps-images" />}
      {open && (
        <div className="steps-body">
          {thinking.map((t, i) => (
            <Thinking key={`t${i}`} text={t} />
          ))}
          {tools.map((t) => (
            <ToolCard key={t.id} t={t} result={results.get(t.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking">
      <button className="thinking-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "▾" : "▸"} Thinking
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}

export function ToolCard({ t, result }: { t: ToolUse; result?: ToolResult }) {
  const changes = changesFromToolUse(t.id, t.name, t.input ?? {});
  const [open, setOpen] = useState(false);
  const state = !result ? "running" : result.isError ? "error" : "ok";
  const command = t.name === "Bash" && typeof t.input?.command === "string" ? (t.input.command as string) : null;
  return (
    <div className={`tool ${state}`}>
      <button className="tool-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-state ${state}`} aria-label={state} />
        <span className="tool-name">{toolLabel(t.name)}</span>
        <span className="tool-summary">{toolSummary(t)}</span>
        {changes.length > 0 && <EditStats {...editStats([t])} />}
        <span className="chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="tool-body">
          {changes.length > 0 ? (
            changes.map((c) => <DiffView key={c.id} before={c.before} after={c.after} />)
          ) : command ? (
            <pre className="tool-io">$ {command}</pre>
          ) : (
            <pre className="tool-io">{JSON.stringify(t.input, null, 2)}</pre>
          )}
          {result && <ResultText r={result} />}
          {result?.images && <ImageStrip images={result.images} />}
        </div>
      )}
    </div>
  );
}

const RESULT_LIMIT = 3000;
function ResultText({ r }: { r: ToolResult }) {
  const [all, setAll] = useState(false);
  if (!r.content && r.images?.length) return null;
  const text = r.content || "(no output)";
  return (
    <div className={`tool-result ${r.isError ? "err" : ""}`}>
      <pre className="tool-io">{all ? text : text.slice(0, RESULT_LIMIT)}</pre>
      {text.length > RESULT_LIMIT && !all && (
        <button className="link" onClick={() => setAll(true)}>
          Show all ({Math.round(text.length / 1000)}k chars)
        </button>
      )}
    </div>
  );
}
