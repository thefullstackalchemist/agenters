import { answeredQuestions, type ToolResult, type ToolUse } from "./model";

/**
 * A question the agent asked, after the fact: each question with the options it offered, the ones you picked
 * marked, and anything you typed instead. While it's still open the AskCard below the chat takes the answer.
 */
export function Answered({ tool, result, live }: { tool: ToolUse; result?: ToolResult; live: boolean }) {
  const questions = answeredQuestions(tool, result);
  const skipped = result?.isError;
  const state = !result ? (live ? "Waiting for your answer" : "Not answered") : skipped ? "You skipped this" : "You answered";
  return (
    <div className={`answered ${!result ? "pending" : skipped ? "skipped" : "done"}`}>
      <div className="answered-head">
        <span className="answered-icon" aria-hidden="true">
          ?
        </span>
        <span className="answered-title">{questions.length > 1 ? `Asked you ${questions.length} questions` : "Asked you"}</span>
        <span className="answered-state">{state}</span>
      </div>
      {questions.map((q, i) => (
        <div key={i} className="answered-q">
          <div className="answered-question">
            {q.header && <span className="ask-chip">{q.header}</span>}
            {q.question}
          </div>
          {q.options.length > 0 && (
            <ul className="answered-options" aria-label="Options">
              {q.options.map((o) => {
                const on = q.chosen.includes(o.label);
                return (
                  <li key={o.label} className={on ? "on" : ""} title={o.description} aria-current={on || undefined}>
                    {on && <span aria-hidden="true">✓ </span>}
                    {o.label}
                  </li>
                );
              })}
            </ul>
          )}
          {q.other && (
            <div className="answered-other">
              <span className="muted">You wrote</span> {q.other}
            </div>
          )}
          {result && !skipped && !q.chosen.length && !q.other && <div className="answered-other muted">No answer recorded</div>}
        </div>
      ))}
      {skipped && result.content && result.content !== "The user skipped the question in Agenters." && <div className="answered-other muted">{result.content}</div>}
    </div>
  );
}
