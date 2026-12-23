import { useState } from "react";
import type { Api } from "../api";
import { go, type Route } from "../routes";
import { HubLogo } from "../components/HubLogo";
import { ThemeSwitch } from "../ThemeSwitch";
import { UsageMeters } from "../UsageMeter";
import { usePuppetAttention } from "../puppet/useAttention";
import { useUnread } from "../useUnread";

/** The bar across the top: brand, search, sections, usage meters, connection and theme. */
export function TopBar({ api, route, connected }: { api: Api; route: Route; connected: boolean }) {
  const [query, setQuery] = useState(route.name === "search" ? route.q : "");
  const unread = useUnread(api);
  const needsYou = usePuppetAttention(api);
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
          <svg viewBox="-6 -6 524 524" aria-hidden="true" fill="currentColor">
            <path d="M256 256L135 75M256 256L435 45M256 256L45 335M256 256L470 375M256 256L285 460" stroke="currentColor" strokeWidth="30" />
            <circle cx="256" cy="256" r="105" />
            <circle cx="135" cy="75" r="44" />
            <circle cx="435" cy="45" r="44" />
            <circle cx="45" cy="335" r="44" />
            <circle cx="470" cy="375" r="44" />
            <circle cx="285" cy="460" r="44" />
          </svg>
        </a>
        <a href="#/puppetmaster" className={`top-icon puppet-icon ${route.name === "puppetmaster" ? "on" : ""}`} title={needsYou ? `Puppetmaster: ${needsYou} waiting for you` : "Puppetmaster: agents working on your tickets"} aria-label="Puppetmaster">
          <RagdollIcon />
          {needsYou > 0 && <span className="pm-badge">{needsYou > 9 ? "9+" : needsYou}</span>}
        </a>
        <a href="#/linear" className={route.name === "linear" ? "on" : ""}>
          Linear
        </a>
        <a href="#/activity" className={route.name === "activity" ? "on" : ""}>
          Activity{unread > 0 && <span className="count">{unread > 99 ? "99+" : unread}</span>}
        </a>
        <a href="#/scouts" className={route.name.startsWith("scout") ? "on" : ""}>
          Scouts
        </a>
        <a href="#/keys" className={route.name === "keys" ? "on" : ""}>
          Keys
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

/** Puppetmaster's mark: a ragdoll on strings, hanging from a marionette's control bar. */
export function RagdollIcon({ size }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 2.5h15M12 1v3.5" strokeWidth="1.9" />
      <path d="M6 2.5v9.2M18 2.5v9.2M12 4.5v3.3M9 2.5v13.6M15 2.5v13.6" strokeWidth="0.7" opacity="0.65" />
      <circle cx="12" cy="9.6" r="2" fill="currentColor" stroke="none" />
      <path d="M12 11.6v4.6M12 12.8l-6 -1.1M12 12.8l6 -1.1M12 16.2l-3 1.6v4M12 16.2l3 1.6v4" strokeWidth="1.7" />
    </svg>
  );
}
