import { useState } from "react";
import type { Api } from "../api";
import { go, type Route } from "../routes";
import { HubLogo } from "../components/HubLogo";
import { ThemeSwitch } from "../ThemeSwitch";
import { UsageMeters } from "../UsageMeter";
import { useUnread } from "../useUnread";

/** The bar across the top: brand, search, sections, usage meters, connection and theme. */
export function TopBar({ api, route, connected }: { api: Api; route: Route; connected: boolean }) {
  const [query, setQuery] = useState(route.name === "search" ? route.q : "");
  const unread = useUnread(api);
  return (
    <header className="topbar">
      <a className="brand" href="#/" onClick={() => setQuery("")}>
        <HubLogo />
        <span>Agenters</span>
      </a>
      <button className="new-chat-btn" title="New chat" aria-label="New chat" onClick={() => go.newChat()}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      </button>
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go.search(query.trim());
        }}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M13 13l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats, commands, files…" aria-label="Search across sessions" />
      </form>
      <nav className="top-nav" aria-label="Sections">
        <a href="#/graph" className={`top-icon ${route.name === "graph" ? "on" : ""}`} title="Graph: projects, their chats and subagents" aria-label="Graph">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 10L4 5M10 10l6-5M10 10v6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="10" cy="10" r="2.6" fill="currentColor" />
            <circle cx="4" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="16" cy="5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="10" cy="16.5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </a>
        <a href="#/activity" className={route.name === "activity" ? "on" : ""}>
          Activity{unread > 0 && <span className="count">{unread > 99 ? "99+" : unread}</span>}
        </a>
        <a href="#/scouts" className={route.name.startsWith("scout") ? "on" : ""}>
          Scouts
        </a>
        <a href="#/settings" className={route.name === "settings" ? "on" : ""}>
          Settings
        </a>
      </nav>
      <UsageMeters api={api} />
      <span className={`conn ${connected ? "on" : ""}`} title={connected ? "Live: connected to the daemon" : "Not connected to the daemon"}>
        <i />
        {connected ? "Live" : "Offline"}
      </span>
      <ThemeSwitch />
    </header>
  );
}
