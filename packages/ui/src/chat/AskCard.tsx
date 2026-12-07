import { useState } from "react";
import type { AgentAsk, AskField, AskQuestion, AskReply } from "@agenters/shared";
import { Markdown } from "../markdown";

type Decide = (d: "allow" | "deny", opts?: { reply?: AskReply; message?: string }) => Promise<void>;

/**
 * When the agent needs answers rather than a yes/no: its questions, a plan to approve, or a form or link
 * from an MCP server. The answer goes back with an "allow"; skipping is a "deny".
 */
export function AskCard({ ask, name, busy, decide }: { ask: AgentAsk; name: string; busy: boolean; decide: Decide }) {
  switch (ask.kind) {
    case "questions":
      return <Questions questions={ask.questions} name={name} busy={busy} decide={decide} />;
    case "plan":
      return <Plan plan={ask.plan} name={name} busy={busy} decide={decide} />;
    case "form":
      return <Form ask={ask} name={name} busy={busy} decide={decide} />;
    case "url":
      return (
        <div className="approval ask">
          <AskHead title={`${ask.source ?? name} needs you to open a link`} detail={ask.message} />
          <a className="ask-url" href={ask.url} target="_blank" rel="noreferrer">
            {ask.url}
          </a>
          <div className="approval-actions">
            <button className="primary" disabled={busy} onClick={() => decide("allow")}>
              Done
            </button>
            <button className="ghost danger" disabled={busy} onClick={() => decide("deny")}>
              Decline
            </button>
          </div>
        </div>
      );
  }
}

const AskHead = ({ title, detail }: { title: string; detail?: string }) => (
  <div className="approval-head">
    <span className="approval-icon">?</span>
    <div>
      <strong>{title}</strong>
      {detail && <div className="ask-detail">{detail}</div>}
    </div>
  </div>
);

function Questions({ questions, name, busy, decide }: { questions: AskQuestion[]; name: string; busy: boolean; decide: Decide }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const answerOf = (q: AskQuestion) => [...(picked[q.id] ?? []), ...(other[q.id]?.trim() ? [other[q.id]!.trim()] : [])];
  const ready = questions.every((q) => answerOf(q).length > 0);
  const toggle = (q: AskQuestion, label: string) =>
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      if (!q.multiSelect) return { ...p, [q.id]: cur[0] === label ? [] : [label] };
      return { ...p, [q.id]: cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label] };
    });
  return (
    <div className="approval ask">
      <AskHead title={`${name} has ${questions.length === 1 ? "a question" : `${questions.length} questions`}`} />
      {questions.map((q) => (
        <fieldset key={q.id} className="ask-q">
          <legend>
            {q.header && <span className="ask-chip">{q.header}</span>}
            {q.question}
            {q.multiSelect && <span className="muted small"> · pick any</span>}
          </legend>
          {q.options.length > 0 && (
            <div className="ask-options">
              {q.options.map((o) => {
                const on = (picked[q.id] ?? []).includes(o.label);
                return (
                  <button key={o.label} type="button" className={`ask-option ${on ? "on" : ""}`} aria-pressed={on} onClick={() => (toggle(q, o.label), !q.multiSelect && setOther((x) => ({ ...x, [q.id]: "" })))}>
                    <span className="ask-label">{o.label}</span>
                    {o.description && <span className="ask-desc">{o.description}</span>}
                  </button>
                );
              })}
            </div>
          )}
          {(q.allowOther || q.options.length === 0) && (
            <input
              className="ask-other"
              type={q.secret ? "password" : "text"}
              placeholder={q.options.length ? "Or type your own answer" : "Your answer"}
              value={other[q.id] ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                setOther((x) => ({ ...x, [q.id]: v }));
                if (v && !q.multiSelect) setPicked((p) => ({ ...p, [q.id]: [] }));
              }}
            />
          )}
        </fieldset>
      ))}
      <div className="approval-actions">
        <button className="primary" disabled={busy || !ready} onClick={() => decide("allow", { reply: { answers: Object.fromEntries(questions.map((q) => [q.id, answerOf(q)])) } })}>
          Send {questions.length === 1 ? "answer" : "answers"}
        </button>
        <button className="ghost" disabled={busy} onClick={() => decide("deny", { message: "The user skipped the question in Agenters." })}>
          Skip
        </button>
      </div>
    </div>
  );
}

function Plan({ plan, name, busy, decide }: { plan: string; name: string; busy: boolean; decide: Decide }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div className="approval ask">
      <AskHead title={`${name} has a plan for you`} detail="Nothing changes until you approve it." />
      <div className="ask-plan">
        <Markdown text={plan || "(empty plan)"} />
      </div>
      <div className="approval-actions">
        <button className="primary" disabled={busy} onClick={() => decide("allow", { reply: { mode: "acceptEdits" } })} title="Approve and let it edit files without asking (commands still ask)">
          Approve, auto-accept edits
        </button>
        <button className="ghost" disabled={busy} onClick={() => decide("allow", { reply: { mode: "default" } })} title="Approve; it asks before each edit and command">
          Approve, ask before edits
        </button>
      </div>
      <div className="ask-feedback">
        <input placeholder="Or tell it what to change…" value={feedback} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === "Enter" && feedback.trim() && decide("deny", { message: feedback.trim() })} />
        <button className="ghost" disabled={busy} onClick={() => decide("deny", { message: feedback.trim() || "Keep planning: the user didn't approve this plan yet." })}>
          Keep planning
        </button>
      </div>
    </div>
  );
}

type Value = string | number | boolean | string[];

function Form({ ask, name, busy, decide }: { ask: Extract<AgentAsk, { kind: "form" }>; name: string; busy: boolean; decide: Decide }) {
  const [values, setValues] = useState<Record<string, Value>>(() => Object.fromEntries(ask.fields.flatMap((f) => (f.default !== undefined ? [[f.key, f.default]] : f.kind === "boolean" ? [[f.key, false]] : []))));
  const set = (k: string, v: Value | undefined) => setValues((x) => { const n = { ...x }; if (v === undefined || v === "") delete n[k]; else n[k] = v; return n; });
  const ready = ask.fields.every((f) => !f.required || (values[f.key] !== undefined && !(Array.isArray(values[f.key]) && !(values[f.key] as string[]).length)));
  return (
    <div className="approval ask">
      <AskHead title={`${ask.source ?? name} needs some input`} detail={ask.message} />
      {ask.fields.map((f) => (
        <label key={f.key} className="ask-field">
          <span>
            {f.label}
            {f.required && " *"}
            {f.description && <span className="muted small"> · {f.description}</span>}
          </span>
          <FieldInput f={f} value={values[f.key]} onChange={(v) => set(f.key, v)} />
        </label>
      ))}
      <div className="approval-actions">
        <button className="primary" disabled={busy || !ready} onClick={() => decide("allow", { reply: { values } })}>
          Send
        </button>
        <button className="ghost danger" disabled={busy} onClick={() => decide("deny")}>
          Decline
        </button>
      </div>
    </div>
  );
}

function FieldInput({ f, value, onChange }: { f: AskField; value: Value | undefined; onChange: (v: Value | undefined) => void }) {
  switch (f.kind) {
    case "boolean":
      return <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case "number":
      return <input type="number" value={typeof value === "number" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
    case "choice":
      return (
        <select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Choose…</option>
          {f.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case "choices": {
      const cur = Array.isArray(value) ? value : [];
      return (
        <span className="ask-options">
          {f.options?.map((o) => (
            <button key={o.value} type="button" className={`ask-option ${cur.includes(o.value) ? "on" : ""}`} onClick={() => onChange(cur.includes(o.value) ? cur.filter((v) => v !== o.value) : [...cur, o.value])}>
              <span className="ask-label">{o.label}</span>
            </button>
          ))}
        </span>
      );
    }
    default:
      return <input type="text" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} />;
  }
}
