import { useRef, useState, type ReactNode } from "react";
import type { ChatModeInfo, ChatModel } from "../api";
import modelsIcon from "../assets/models.png";
import modesIcon from "../assets/modes.png";
import { MaskIcon } from "../components/MaskIcon";

/**
 * A round button in the chat's left column whose panel opens beside it: on hover, or pinned open by a click.
 * Esc closes it.
 */
function RailButton({ icon, label, className, title, children }: { icon: string; label: string; className?: string; title: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef<number>();
  const show = () => (window.clearTimeout(closeTimer.current), setOpen(true));
  const hide = () => !pinned && (closeTimer.current = window.setTimeout(() => setOpen(false), 250));
  const close = () => (setPinned(false), setOpen(false));
  return (
    <span className={`rail-item ${className ?? ""}`} onMouseEnter={show} onMouseLeave={hide} onKeyDown={(e) => e.key === "Escape" && close()}>
      <button type="button" className={`shells-btn ${pinned ? "on" : ""}`} title={label} aria-label={label} aria-expanded={open} onClick={() => (setPinned(!pinned), setOpen(!pinned))}>
        <MaskIcon src={icon} />
      </button>
      {open && (
        <div className="shells-panel rail-panel" role="dialog" aria-label={title}>
          {children(close)}
        </div>
      )}
    </span>
  );
}

const effortLabel = (x: string) => (x === "xhigh" ? "Extra high" : x[0]!.toUpperCase() + x.slice(1));

/** The chat's model and reasoning effort. Applies from the next message. */
export function ModelButton({ models, value, effort, onChange }: { models: ChatModel[]; value: string; effort?: string; onChange: (model: string, effort: string | undefined) => void }) {
  const [showMore, setShowMore] = useState(false);
  if (models.length < 2) return null;
  const current = models.find((m) => m.id === value) ?? models[0]!;
  const efforts = current.efforts ?? [];
  const shownEffort = effort ?? current.defaultEffort;
  const option = (m: ChatModel) => (
    <li key={m.id}>
      <button type="button" role="option" aria-selected={m.id === current.id} className={m.id === current.id ? "on" : ""} onClick={() => onChange(m.id, m.efforts?.includes(effort ?? "") ? effort : m.defaultEffort)}>
        <span className="rail-name">{m.label}</span>
        {m.description && <span className="rail-desc">{m.description}</span>}
      </button>
    </li>
  );
  return (
    <RailButton icon={modelsIcon} title="Model" label={`Model: ${current.label}${shownEffort ? ` · ${effortLabel(shownEffort)} effort` : ""}`}>
      {() => (
        <>
          <div className="shells-head">
            <strong>Model</strong>
            <span className="rail-hint">Applies from your next message</span>
          </div>
          <ul className="rail-list" role="listbox" aria-label="Models">
            {models.filter((m) => !m.more).map(option)}
            {models.some((m) => m.more) && (
              <li>
                <button type="button" className="rail-more" aria-expanded={showMore || !!current.more} onClick={() => setShowMore(!showMore)}>
                  {showMore || current.more ? "▾" : "▸"} More models
                </button>
              </li>
            )}
            {(showMore || current.more) && models.filter((m) => m.more).map(option)}
          </ul>
          {efforts.length > 0 && (
            <div className="model-effort" role="radiogroup" aria-label="Reasoning effort" title="How hard the model thinks before answering">
              <span className="rail-hint">Effort</span>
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
        </>
      )}
    </RailButton>
  );
}

/** How the agent works: its permission modes (Claude: Default, Plan, Accept edits…; Codex: Auto, Read only…). Switches now. */
export function ModeButton({ modes, value, onChange }: { modes: ChatModeInfo[]; value: string; onChange: (id: string) => void }) {
  if (modes.length < 2) return null;
  const current = modes.find((m) => m.id === value) ?? modes[0]!;
  // Coloured when not the agent's first (usual) mode, so Plan or Full access shows at a glance.
  return (
    <RailButton icon={modesIcon} title="Mode" className={`rail-mode mode-${current.id} ${current.id !== modes[0]!.id ? "changed" : ""}`} label={`Mode: ${current.label}. Shift+Tab in the message box switches modes.`}>
      {(close) => (
        <>
          <div className="shells-head">
            <strong>Mode</strong>
            <span className="rail-hint">Shift+Tab switches</span>
          </div>
          <ul className="rail-list" role="listbox" aria-label="Modes">
            {modes.map((m) => (
              <li key={m.id}>
                <button type="button" role="option" aria-selected={m.id === current.id} className={m.id === current.id ? "on" : ""} onClick={() => (onChange(m.id), close())}>
                  <span className="rail-name">{m.label}</span>
                  {m.description && <span className="rail-desc">{m.description}</span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </RailButton>
  );
}
