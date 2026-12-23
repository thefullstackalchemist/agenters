import { useEffect, useState } from "react";
import { ASSISTANT_ID } from "@agenters/shared";
import { parseScoutRoute, type ScoutRoute } from "./scouts/routes";

/** The tabs of a chat's page; part of its address (#/s/<id>/<tab>), so a reload keeps you on the same one. */
export const SESSION_TABS = ["chat", "changes", "files", "timeline", "context"] as const;
export type SessionTab = (typeof SESSION_TABS)[number];

export type Route =
  | { name: "list" }
  | { name: "assistant" }
  | { name: "session"; id: string; tab?: SessionTab }
  | { name: "variant"; id: string }
  | { name: "search"; q: string }
  | { name: "new"; cwd?: string; agent?: string }
  | { name: "settings" }
  | { name: "activity" }
  | { name: "graph" }
  | { name: "puppetmaster" }
  | { name: "keys" }
  | { name: "linear" }
  | ScoutRoute;

export function parseRoute(hash = location.hash): Route {
  const h = hash.replace(/^#/, "");
  const s = /^\/s\/([^/]+)(?:\/([a-z]+))?$/.exec(h);
  // The assistant's approvals open "its session" from notifications and the island.
  if (h === "/agenters" || (s && decodeURIComponent(s[1]!) === ASSISTANT_ID)) return { name: "assistant" };
  if (s) return { name: "session", id: decodeURIComponent(s[1]!), tab: SESSION_TABS.find((t) => t === s[2]) };
  const v = /^\/v\/(.+)$/.exec(h);
  if (v) return { name: "variant", id: decodeURIComponent(v[1]!) };
  const q = /^\/search\/(.*)$/.exec(h);
  if (q) return { name: "search", q: decodeURIComponent(q[1]!) };
  const n = /^\/new(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(h);
  if (n) return { name: "new", cwd: n[1] ? decodeURIComponent(n[1]) : undefined, agent: n[2] ? decodeURIComponent(n[2]) : undefined };
  if (h === "/settings") return { name: "settings" };
  if (h === "/activity") return { name: "activity" };
  if (h === "/graph") return { name: "graph" };
  if (h === "/puppetmaster") return { name: "puppetmaster" };
  if (h === "/keys") return { name: "keys" };
  if (h === "/linear") return { name: "linear" };
  return parseScoutRoute(h) ?? { name: "list" };
}

export const go = {
  session: (id: string, tab?: SessionTab) => (location.hash = `/s/${encodeURIComponent(id)}${tab && tab !== "chat" ? `/${tab}` : ""}`),
  search: (q: string) => (location.hash = q ? `/search/${encodeURIComponent(q)}` : "/"),
  /** New chat, optionally in a project and with an agent picked. */
  newChat: (cwd?: string, agent?: string) => (location.hash = cwd ? `/new/${encodeURIComponent(cwd)}${agent ? `/${encodeURIComponent(agent)}` : ""}` : "/new"),
  home: () => (location.hash = "/"),
};

/** The current page, following the address bar. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseRoute);
  useEffect(() => {
    const on = () => setRoute(parseRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
