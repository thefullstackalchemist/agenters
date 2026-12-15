import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ACTIVE_ACTIVITIES, baseName, hueOf } from "@agenters/shared";
import type { Api, Project, Session } from "../api";
import { useProjectName } from "../projectNames";
import { useAgents } from "../agents";
import { AgentGlyph } from "../components/AgentGlyph";
import { go } from "../routes";
import { stored } from "../storage";
import { SessionRow } from "./SessionRow";

/** Project groups you folded (their folders), kept between launches. */
const FOLDED_KEY = "agenters.collapsedProjects";

function loadFolded(): Set<string> {
  try {
    const v: unknown = JSON.parse(stored.get(FOLDED_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Chats by project, in list order (the project with the latest chat first). */
function byProject(sessions: Session[]): { dir: string; chats: Session[] }[] {
  const groups = new Map<string, Session[]>();
  for (const s of sessions) {
    const dir = s.project_dir ?? s.cwd ?? "";
    groups.set(dir, [...(groups.get(dir) ?? []), s]);
  }
  return [...groups].map(([dir, chats]) => ({ dir, chats }));
}

/**
 * Chats folded into a group per project: a coloured label (click to fold) and the chats under a line in the
 * same colour. A folded group shows the logo of an agent working inside it. On an agent's tab, the label
 * also shows the project's chats with other agents (logo × count; click to switch tabs). + starts a chat there.
 */
export function ProjectGroups({
  api,
  sessions,
  finished,
  selectedId,
  projects,
  agent,
  onAgent,
}: {
  api: Api;
  sessions: Session[];
  finished: Set<string>;
  selectedId?: string;
  projects: Project[];
  /** The agent tab you're on (null: every agent). */
  agent: string | null;
  onAgent: (agent: string) => void;
}) {
  const perAgent = new Map(projects.map((p) => [p.project_dir, p.agents]));
  const [folded, setFolded] = useState(loadFolded);
  const projectName = useProjectName();
  /** The project being renamed (inline, in place of its label). */
  const [renaming, setRenaming] = useState<string | null>(null);
  /**
   * Projects whose idle chats you've revealed, with which chats were active then. Starting another chat (or one
   * stopping) changes that, and the idle ones fold away again.
   */
  const [showIdle, setShowIdle] = useState<Map<string, string>>(() => new Map());
  const toggleIdle = (dir: string, activeKey: string) =>
    setShowIdle((prev) => {
      const next = new Map(prev);
      if (next.get(dir) === activeKey) next.delete(dir);
      else next.set(dir, activeKey);
      return next;
    });
  const list = useRef<HTMLUListElement>(null);
  const agents = useAgents();

  const setOpen = (dir: string, open: boolean) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(dir);
      else next.add(dir);
      stored.set(FOLDED_KEY, JSON.stringify([...next]));
      return next;
    });

  // A project pill elsewhere (e.g. in a chat's header) asks to show its project: open that group, scroll to it.
  useEffect(() => {
    const on = (e: Event) => {
      const dir = (e as CustomEvent<string>).detail;
      if (!dir) return;
      setOpen(dir, true);
      requestAnimationFrame(() => list.current?.querySelector(`[data-project="${CSS.escape(dir)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    };
    window.addEventListener("agenters:project", on);
    return () => window.removeEventListener("agenters:project", on);
  }, []);

  return (
    <ul className="sessions grouped" ref={list}>
      {byProject(sessions).map(({ dir, chats }) => {
        const open = !folded.has(dir);
        const busy = chats.find((c) => c.activity === "working" || c.activity === "waiting");
        const others = agent ? Object.entries(perAgent.get(dir) ?? {}).filter(([id]) => id !== agent) : [];
        // With something going on here, idle chats fold away behind a +/− line, so this project doesn't push the others down.
        // The chat you have open always shows, but opening one doesn't fold its project.
        const active = (c: Session) => ACTIVE_ACTIVITIES.includes(c.activity) || finished.has(c.id);
        const awake = (c: Session) => active(c) || c.id === selectedId;
        const idle = chats.filter((c) => !awake(c)).length;
        const canFold = idle > 0 && chats.some(active);
        const activeKey = chats.filter(active).map((c) => c.id).sort().join(" ");
        const idleShown = !canFold || showIdle.get(dir) === activeKey;
        const visible = idleShown ? chats : chats.filter(awake);
        return (
          <li key={dir} className={`project-group ${open ? "open" : ""} ${!open && chats.some((c) => finished.has(c.id)) ? "has-finished" : ""}`} data-project={dir} style={{ "--pill-h": String(hueOf(dir)) } as CSSProperties}>
            <div className="group-head">
              {renaming === dir ? (
                <RenameInput
                  initial={projectName(dir)}
                  folder={baseName(dir)}
                  onDone={(name) => {
                    setRenaming(null);
                    if (name !== undefined && name !== projectName(dir)) void api.renameProject(dir, name === baseName(dir) ? "" : name).catch(() => {});
                  }}
                />
              ) : (
                <button className="group-label" aria-expanded={open} title={`${dir}\nDouble-click to rename`} onClick={() => setOpen(dir, !open)} onDoubleClick={() => dir && setRenaming(dir)}>
                  <span className="group-caret" aria-hidden="true" />
                  {projectName(dir) || "No project"}
                  {busy && !open && <AgentGlyph brand={agents.brand(busy.agent)} size={13} active />}
                </button>
              )}
              {dir && renaming !== dir && (
                <button className="group-rename" title="Rename this project in Agenters (the folder keeps its name)" aria-label={`Rename ${projectName(dir)}`} onClick={() => setRenaming(dir)}>
                  ✎
                </button>
              )}
              {dir && (
                <button className="group-new" title={`New chat in ${projectName(dir)}${agent ? ` with ${agents.get(agent)?.displayName ?? agent}` : ""}`} aria-label={`New chat in ${projectName(dir)}`} onClick={() => go.newChat(dir, agent ?? undefined)}>
                  +
                </button>
              )}
              {others.map(([id, n]) => {
                const name = agents.get(id)?.displayName ?? id;
                return (
                  <button key={id} className="group-other" title={`${n} ${name} chat${n > 1 ? "s" : ""} here. Show ${name}'s chats`} onClick={() => onAgent(id)}>
                    <AgentGlyph brand={agents.brand(id)} size={12} active />
                    {n > 1 && <span>×{n}</span>}
                  </button>
                );
              })}
            </div>
            {open && canFold && (
              <button className="group-idle" aria-expanded={idleShown} title={idleShown ? "Hide the idle chats" : "Show the idle chats too"} onClick={() => toggleIdle(dir, activeKey)}>
                <span className="group-idle-icon" aria-hidden="true">{idleShown ? "−" : "+"}</span>
                <span>{idleShown ? `Hide ${idle} idle` : `${idle} idle`}</span>
              </button>
            )}
            {open && (
              <ul className="group-chats">
                {visible.map((s) => (
                  <li key={s.id}>
                    <SessionRow s={s} selected={s.id === selectedId} finished={finished.has(s.id)} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The project label as a text box: Enter or leaving saves, Esc cancels, an empty name goes back to the folder's. */
function RenameInput({ initial, folder, onDone }: { initial: string; folder: string; onDone: (name: string | undefined) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | undefined) => {
    if (done.current) return;
    done.current = true;
    onDone(name === undefined ? undefined : name.trim() || folder);
  };
  return (
    <input
      className="group-label group-rename-input"
      value={value}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      placeholder={folder}
      maxLength={80}
      aria-label="Project name"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        else if (e.key === "Escape") finish(undefined);
      }}
      onBlur={() => finish(value)}
    />
  );
}
