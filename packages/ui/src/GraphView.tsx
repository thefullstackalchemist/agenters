import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ACTIVITY_LABEL, baseName, hueOf } from "@agenters/shared";
import type { Api, Session } from "./api";
import { useAgents } from "./agents";
import { AgentGlyph } from "./components/AgentGlyph";
import { HubLogo } from "./components/HubLogo";
import { timeAgo } from "./format";
import { go } from "./routes";
import { useStoredString } from "./storage";

const WINDOWS = [
  { key: "1d", label: "1 day", ms: 24 * 3600_000 },
  { key: "1w", label: "1 week", ms: 7 * 24 * 3600_000 },
  { key: "all", label: "All", ms: Infinity },
] as const;
/** Chats drawn per project (most recent first); the rest become one "+N" node. */
const PER_PROJECT = 12;

interface Placed {
  x: number;
  y: number;
}
interface ChatNode extends Placed {
  s: Session;
  subs: (Placed & { s: Session })[];
}
interface ProjectNode extends Placed {
  dir: string;
  name: string;
  hue: number;
  chats: ChatNode[];
  more?: Placed & { n: number };
}

const at = (r: number, a: number): Placed => ({ x: r * Math.cos(a), y: r * Math.sin(a) });

/**
 * A radial layout, no physics: projects on the first ring, their chats on the second, subagents on the
 * third. Each project gets an arc in proportion to what hangs off it, so busy projects get room.
 */
export function layoutGraph(sessions: Session[]) {
  const subsOf = new Map<string, Session[]>();
  for (const s of sessions) if (s.parent_session_id) subsOf.set(s.parent_session_id, [...(subsOf.get(s.parent_session_id) ?? []), s]);
  const byProject = new Map<string, Session[]>();
  for (const s of sessions) if (!s.parent_session_id) byProject.set(s.project_dir ?? "", [...(byProject.get(s.project_dir ?? "") ?? []), s]);

  const groups = [...byProject].map(([dir, list]) => {
    const recent = [...list].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
    const shown = recent.slice(0, PER_PROJECT);
    const weights = shown.map((s) => 1 + 0.5 * (subsOf.get(s.id)?.length ?? 0));
    const hidden = recent.length - shown.length;
    return { dir, shown, weights, hidden, weight: weights.reduce((a, b) => a + b, 0) + (hidden ? 1 : 0) };
  });
  groups.sort((a, b) => b.weight - a.weight);
  const total = groups.reduce((a, g) => a + g.weight, 0) || 1;
  const leaves = Math.max(total, 6);
  // Rings grow with the number of things on them, so nodes don't overlap.
  const r1 = Math.max(130, groups.length * 22);
  const r2 = Math.max(r1 + 130, (leaves * 34) / (2 * Math.PI));
  const r3 = r2 + 80;

  let angle = -Math.PI / 2;
  const projects: ProjectNode[] = groups.map((g) => {
    const span = (2 * Math.PI * g.weight) / total;
    const start = angle;
    angle += span;
    const unit = span / g.weight;
    let a = start;
    const chats: ChatNode[] = g.shown.map((s, i) => {
      const w = g.weights[i]!;
      const mid = a + (unit * w) / 2;
      const subs = subsOf.get(s.id) ?? [];
      const subSpan = Math.min(unit * w, 0.5);
      const node: ChatNode = {
        s,
        ...at(r2, mid),
        subs: subs.map((sub, j) => ({ s: sub, ...at(r3, mid - subSpan / 2 + (subSpan * (j + 0.5)) / subs.length) })),
      };
      a += unit * w;
      return node;
    });
    return {
      dir: g.dir,
      name: g.dir ? baseName(g.dir) : "No project",
      hue: hueOf(g.dir),
      ...at(r1, start + span / 2),
      chats,
      more: g.hidden ? { n: g.hidden, ...at(r2, a + unit / 2) } : undefined,
    };
  });
  return { projects, radius: r3 + 90 };
}

/** Agenters at the centre, your projects around it, each project's chats (tagged by agent) and their subagents. */
export function GraphView({ api, tick }: { api: Api; tick: number }) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [windowKey, setWindowKey] = useStoredString("agenters.graph.window");
  const win = WINDOWS.find((w) => w.key === windowKey) ?? WINDOWS[1];
  const agents = useAgents();
  useEffect(() => {
    api.sessions({ subagents: true }).then(setSessions, () => setSessions([]));
  }, [api, tick]);

  const inWindow = useMemo(() => {
    const since = Date.now() - win.ms;
    const all = sessions ?? [];
    const roots = new Set(all.filter((s) => !s.parent_session_id && Date.parse(s.last_seen) >= since).map((s) => s.id));
    return all.filter((s) => roots.has(s.parent_session_id ?? s.id));
  }, [sessions, win]);
  const { projects, radius } = useMemo(() => layoutGraph(inWindow), [inWindow]);

  // Fit the drawing to the pane.
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1.4, (0.96 * Math.min(el.clientWidth, el.clientHeight || el.clientWidth)) / (2 * radius)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [radius]);

  const chatCount = projects.reduce((a, p) => a + p.chats.length + (p.more?.n ?? 0), 0);
  const subCount = projects.reduce((a, p) => a + p.chats.reduce((b, c) => b + c.subs.length, 0), 0);
  const size = 2 * radius;
  const pos = (p: Placed): CSSProperties => ({ left: radius + p.x, top: radius + p.y });

  return (
    <article className="detail graph">
      <div className="activity-head">
        <h1>Graph</h1>
        <span className="muted small">
          {projects.length} project{projects.length === 1 ? "" : "s"} · {chatCount} chat{chatCount === 1 ? "" : "s"} · {subCount} subagent{subCount === 1 ? "" : "s"}
        </span>
      </div>
      <div className="row act-controls">
        <div className="chips" role="group" aria-label="Chats active in">
          {WINDOWS.map((w) => (
            <button key={w.key} className={win.key === w.key ? "on" : ""} onClick={() => setWindowKey(w.key)}>
              {w.label}
            </button>
          ))}
        </div>
      </div>
      {sessions === null ? (
        <div className="empty">Loading…</div>
      ) : !projects.length ? (
        <div className="empty">No chats in this window.</div>
      ) : (
        <div className="graph-box" ref={box}>
          <div className="graph-fit" style={{ width: size * scale, height: size * scale }}>
          <div className="graph-canvas" style={{ width: size, height: size, transform: `scale(${scale})` }}>
            <svg width={size} height={size} viewBox={`${-radius} ${-radius} ${size} ${size}`} aria-hidden="true">
              {projects.map((p) => (
                <g key={p.dir} style={{ "--pill-h": String(p.hue) } as CSSProperties}>
                  <line className="edge hub" x1={0} y1={0} x2={p.x} y2={p.y} />
                  {p.chats.map((c) => (
                    <g key={c.s.id}>
                      <line className="edge chat" x1={p.x} y1={p.y} x2={c.x} y2={c.y} />
                      {c.subs.map((sub) => (
                        <line key={sub.s.id} className="edge sub" x1={c.x} y1={c.y} x2={sub.x} y2={sub.y} />
                      ))}
                    </g>
                  ))}
                  {p.more && <line className="edge chat" x1={p.x} y1={p.y} x2={p.more.x} y2={p.more.y} />}
                </g>
              ))}
            </svg>
            <span className="g-node g-hub" style={pos({ x: 0, y: 0 })} title="Agenters">
              <HubLogo />
            </span>
            {projects.map((p) => (
              <div key={p.dir} style={{ "--pill-h": String(p.hue) } as CSSProperties}>
                <button className="g-node g-project" style={pos(p)} title={p.dir || "Chats without a project"} onClick={() => p.dir && go.newChat(p.dir)}>
                  <span className="g-dot" />
                  <span className="g-label">{p.name}</span>
                </button>
                {p.chats.map((c) => {
                  const brand = agents.brand(c.s.agent);
                  const a = c.s.activity;
                  return (
                    <div key={c.s.id}>
                      <button
                        className={`g-node g-chat ${a}`}
                        style={pos(c)}
                        title={`${c.s.name ?? "Untitled chat"}\n${brand.displayName} · ${ACTIVITY_LABEL[a]} · ${timeAgo(c.s.last_seen)}`}
                        onClick={() => go.session(c.s.id)}
                      >
                        <AgentGlyph brand={brand} size={20} active motion={a === "working" ? "spin" : a === "waiting" ? "breathe" : undefined} />
                      </button>
                      {c.subs.map((sub) => (
                        <button key={sub.s.id} className={`g-node g-sub ${sub.s.activity}`} style={pos(sub)} title={`Subagent: ${sub.s.agent_type ?? sub.s.name ?? "subagent"} · ${ACTIVITY_LABEL[sub.s.activity]}`} onClick={() => go.session(sub.s.id)} />
                      ))}
                    </div>
                  );
                })}
                {p.more && (
                  <span className="g-node g-more" style={pos(p.more)} title={`${p.more.n} older chats in ${p.name}`}>
                    +{p.more.n}
                  </span>
                )}
              </div>
            ))}
          </div>
          </div>
        </div>
      )}
    </article>
  );
}
