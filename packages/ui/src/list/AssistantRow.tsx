import type { Api } from "../api";
import { goAssistant, useAssistant } from "../AssistantView";
import { HubLogo } from "../components/HubLogo";

/** The assistant, pinned at the top of the chat list. */
export function AssistantRow({ api, selected }: { api: Api; selected: boolean }) {
  const state = useAssistant(api);
  // The latest thing Agenters said, as the row's preview.
  const lastText = [...(state?.messages ?? [])]
    .reverse()
    .flatMap((m) => (m.role === "assistant" ? m.blocks : []))
    .find((b): b is { type: "text"; text: string } => b.type === "text");
  const line = state?.busy ? (state.activity ?? "Thinking…") : (lastText?.text ?? "Ask about your chats, start agents…");
  return (
    <ul className="sessions pinned">
      <li>
        <button className={`session-row assistant-row ${selected ? "selected" : ""}`} onClick={goAssistant} title="Talk to Agenters (⌘K)">
          <div className="row-top">
            <HubLogo className="assistant-mark" />
            <span className="name">Agenters</span>
            <kbd className="muted">⌘K</kbd>
          </div>
          <div className="row-meta">
            <span className={`activity-label ${state?.busy ? "working" : "idle"}`}>{state?.busy ? "Working" : "Assistant"}</span>
            <span className="assistant-line">{line}</span>
          </div>
        </button>
      </li>
    </ul>
  );
}
