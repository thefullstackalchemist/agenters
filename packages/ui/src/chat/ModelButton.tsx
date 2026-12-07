import { useRef, useState } from "react";
import type { ChatModel } from "../api";
import modelsIcon from "../assets/models.png";
import { MaskIcon } from "../components/MaskIcon";

const effortLabel = (x: string) => (x === "xhigh" ? "Extra high" : x[0]!.toUpperCase() + x.slice(1));

/**
 * The chat's model and reasoning effort, as a round button in the chat's left column (under the shells), so the
 * message box keeps its room. Hover or click opens the list beside it. Applies from the next message.
 */
export function ModelButton({ models, value, effort, onChange }: { models: ChatModel[]; value: string; effort?: string; onChange: (model: string, effort: string | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef<number>();
  if (models.length < 2) return null;
  const current = models.find((m) => m.id === value) ?? models[0]!;
  const efforts = current.efforts ?? [];
  const shownEffort = effort ?? current.defaultEffort;
  const label = `Model: ${current.label}${shownEffort ? ` · ${effortLabel(shownEffort)} effort` : ""}`;
  const show = () => (window.clearTimeout(closeTimer.current), setOpen(true));
  const hide = () => !pinned && (closeTimer.current = window.setTimeout(() => setOpen(false), 250));
  const close = () => (setPinned(false), setOpen(false));
  return (
    <span className="rail-item" onMouseEnter={show} onMouseLeave={hide} onKeyDown={(e) => e.key === "Escape" && close()}>
      <button type="button" className={`shells-btn ${pinned ? "on" : ""}`} title={label} aria-label={label} aria-expanded={open} onClick={() => (setPinned(!pinned), setOpen(!pinned))}>
        <MaskIcon src={modelsIcon} />
      </button>
      {open && (
        <div className="shells-panel model-panel" role="dialog" aria-label="Model">
          <div className="shells-head">
            <strong>Model</strong>
            <span className="model-hint">Applies from your next message</span>
          </div>
          <ul className="model-list" role="listbox" aria-label="Models">
            {models.map((m) => (
              <li key={m.id}>
                <button type="button" role="option" aria-selected={m.id === current.id} className={m.id === current.id ? "on" : ""} onClick={() => onChange(m.id, m.efforts?.includes(effort ?? "") ? effort : m.defaultEffort)}>
                  <span className="model-name">{m.label}</span>
                  {m.description && <span className="model-desc">{m.description}</span>}
                </button>
              </li>
            ))}
          </ul>
          {efforts.length > 0 && (
            <div className="model-effort" role="radiogroup" aria-label="Reasoning effort" title="How hard the model thinks before answering">
              <span className="model-hint">Effort</span>
              {!current.defaultEffort && (
                <button type="button" role="radio" aria-checked={!effort} className={!effort ? "on" : ""} onClick={() => onChange(current.id, undefined)}>
                  Default
                </button>
              )}
              {efforts.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={shownEffort === x} className={shownEffort === x ? "on" : ""} onClick={() => onChange(current.id, x)}>
                  {effortLabel(x)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
