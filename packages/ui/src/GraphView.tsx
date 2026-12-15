import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { ACTIVITY_LABEL, baseName, hueOf } from "@agenters/shared";
import { useProjectName } from "./projectNames";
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
/** Chats drawn per project (most recent first), and subagents per chat; the rest become one "+N" node. */
const PER_PROJECT = 12;
const SUBS_SHOWN = 4;

type Kind = "hub" | "project" | "chat" | "sub" | "more";
export interface GraphNode extends SimulationNodeDatum {
  id: string;
  kind: Kind;
  /** Collision radius in px. */
  r: number;
  hue: number;
  session?: Session;
  dir?: string;
  label?: string;
  count?: number;
  x?: number;
  y?: number;
}
type GraphLink = SimulationLinkDatum<GraphNode> & { kind: "hub" | "chat" | "sub"; hue: number; dist: number };

/**
 * A gravity layout (d3-force): Agenters pinned at the centre, projects pushed out from it, each project's
 * chats pulled to their project and subagents to their chat, nothing overlapping. Run to rest up front
 * (no animation), so the picture is stable. Busy chats show at most a few subagents plus a "+N" bubble.
 */
export function layoutGraph(sessions: Session[], nameOf: (dir: string) => string = baseName) {
  const subsOf = new Map<string, Session[]>();
  for (const s of sessions) if (s.parent_session_id) subsOf.set(s.parent_session_id, [...(subsOf.get(s.parent_session_id) ?? []), s]);
  const byProject = new Map<string, Session[]>();
  for (const s of sessions) if (!s.parent_session_id) byProject.set(s.project_dir ?? "", [...(byProject.get(s.project_dir ?? "") ?? []), s]);

  const nodes: GraphNode[] = [{ id: "hub", kind: "hub", r: 34, hue: 0, fx: 0, fy: 0 }];
  const links: GraphLink[] = [];
  const recent = (list: Session[]) => [...list].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
  for (const [dir, list] of byProject) {
    const hue = hueOf(dir);
    const p: GraphNode = { id: `p:${dir}`, kind: "project", r: 20, hue, dir, label: dir ? nameOf(dir) : "No project" };
    nodes.push(p);
    links.push({ source: "hub", target: p.id, kind: "hub", hue, dist: 150 });
    const sorted = recent(list);
    for (const s of sorted.slice(0, PER_PROJECT)) {
      const c: GraphNode = { id: s.id, kind: "chat", r: 20, hue, session: s };
      nodes.push(c);
      links.push({ source: p.id, target: c.id, kind: "chat", hue, dist: 70 });
      const subs = recent(subsOf.get(s.id) ?? []);
      for (const sub of subs.slice(0, SUBS_SHOWN)) {
        nodes.push({ id: sub.id, kind: "sub", r: 8, hue, session: sub });
        links.push({ source: c.id, target: sub.id, kind: "sub", hue, dist: 30 });
      }
      if (subs.length > SUBS_SHOWN) {
        const n = subs.length - SUBS_SHOWN;
        nodes.push({ id: `more:${s.id}`, kind: "more", r: 15, hue, count: n, label: `${n} more subagents`, session: s });
        links.push({ source: c.id, target: `more:${s.id}`, kind: "sub", hue, dist: 34 });
      }
    }
    if (sorted.length > PER_PROJECT) {
      const n = sorted.length - PER_PROJECT;
      nodes.push({ id: `more:${dir}`, kind: "more", r: 15, hue, count: n, label: `${n} older chats` });
      links.push({ source: p.id, target: `more:${dir}`, kind: "chat", hue, dist: 70 });
    }
  }

  const charge: Record<Kind, number> = { hub: -600, project: -420, chat: -160, sub: -40, more: -80 };
  forceSimulation(nodes)
    .force("link", forceLink<GraphNode, GraphLink>(links).id((n) => n.id).distance((l) => l.dist).strength(0.9))
    .force("charge", forceManyBody<GraphNode>().strength((n) => charge[n.kind]))
    .force("collide", forceCollide<GraphNode>((n) => n.r + 6).iterations(2))
    .force("x", forceX(0).strength(0.04))
    .force("y", forceY(0).strength(0.04))
    .stop()
    .tick(320);

  // Bounds, with room for project labels under their dots.
  let minX = 0, minY = 0, maxX = 0, maxY = 0;
  for (const n of nodes) {
    minX = Math.min(minX, n.x! - n.r - 50);
    maxX = Math.max(maxX, n.x! + n.r + 50);
    minY = Math.min(minY, n.y! - n.r - 10);
    maxY = Math.max(maxY, n.y! + n.r + 30);
  }
  return { nodes, links, box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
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
  const projectName = useProjectName();
  const { nodes, links, box: bounds } = useMemo(() => layoutGraph(inWindow, projectName), [inWindow, projectName]);

  // Fit the drawing to the pane.
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1.3, (0.96 * el.clientWidth) / bounds.w, (0.96 * (el.clientHeight || el.clientWidth)) / bounds.h));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bounds.w, bounds.h]);

  const projects = nodes.filter((n) => n.kind === "project").length;
  const chats = inWindow.filter((s) => !s.parent_session_id).length;
  const subs = inWindow.length - chats;
  const pos = (n: GraphNode): CSSProperties => ({ left: n.x! - bounds.x, top: n.y! - bounds.y, "--pill-h": String(n.hue) } as CSSProperties);
  const end = (v: string | number | GraphNode) => v as GraphNode;

  return (
    <article className="detail graph">
      <div className="activity-head">
        <h1>Graph</h1>
        <span className="muted small">
          {projects} project{projects === 1 ? "" : "s"} · {chats} chat{chats === 1 ? "" : "s"} · {subs} subagent{subs === 1 ? "" : "s"}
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
      ) : projects === 0 ? (
        <div className="empty">No chats in this window.</div>
      ) : (
        <div className="graph-box" ref={box}>
          <div className="graph-fit" style={{ width: bounds.w * scale, height: bounds.h * scale }}>
            <div className="graph-canvas" style={{ width: bounds.w, height: bounds.h, transform: `scale(${scale})` }}>
              <svg width={bounds.w} height={bounds.h} viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`} aria-hidden="true">
                {links.map((l, i) => (
                  <line key={i} className={`edge ${l.kind}`} style={{ "--pill-h": String(l.hue) } as CSSProperties} x1={end(l.source).x} y1={end(l.source).y} x2={end(l.target).x} y2={end(l.target).y} />
                ))}
              </svg>
              {nodes.map((n) => {
                switch (n.kind) {
                  case "hub":
                    return (
                      <span key={n.id} className="g-node g-hub" style={pos(n)} title="Agenters">
                        <HubLogo className="g-hub-logo" />
                      </span>
                    );
                  case "project":
                    return (
                      <button key={n.id} className="g-node g-project" style={pos(n)} title={n.dir || "Chats without a project"} onClick={() => n.dir && go.newChat(n.dir)}>
                        <span className="g-dot" />
                        <span className="g-label">{n.label}</span>
                      </button>
                    );
                  case "chat": {
                    const s = n.session!;
                    const brand = agents.brand(s.agent);
                    return (
                      <button
                        key={n.id}
                        className={`g-node g-chat ${s.activity}`}
                        style={pos(n)}
                        title={`${s.name ?? "Untitled chat"}\n${brand.displayName} · ${ACTIVITY_LABEL[s.activity]} · ${timeAgo(s.last_seen)}`}
                        onClick={() => go.session(s.id)}
                      >
                        <AgentGlyph brand={brand} size={20} active motion={s.activity === "working" ? "spin" : s.activity === "waiting" ? "breathe" : undefined} />
                      </button>
                    );
                  }
                  case "sub": {
                    const s = n.session!;
                    return <button key={n.id} className={`g-node g-sub ${s.activity}`} style={pos(n)} title={`Subagent: ${s.agent_type ?? s.name ?? "subagent"} · ${ACTIVITY_LABEL[s.activity]}`} onClick={() => go.session(s.id)} />;
                  }
                  case "more":
                    return n.session ? (
                      <button key={n.id} className="g-node g-more" style={pos(n)} title={`${n.label}: open the chat to see them all`} onClick={() => go.session(n.session!.id, "timeline")}>
                        +{n.count}
                      </button>
                    ) : (
                      <span key={n.id} className="g-node g-more" style={pos(n)} title={n.label}>
                        +{n.count}
                      </span>
                    );
                }
              })}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
