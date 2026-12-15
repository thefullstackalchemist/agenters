import { useCallback, useEffect, useState } from "react";
import type { AgentMcp, McpServer, McpServerSpec, McpTransport } from "@agenters/shared";
import type { Api, Project } from "./api";
import { shortPath } from "./format";
import { useAgents } from "./agents";
import { AgentGlyph } from "./components/AgentGlyph";

const TRANSPORT_LABEL: Record<McpTransport, string> = { stdio: "Command (stdio)", http: "HTTP", sse: "SSE" };

/** "npx -y my-server --dir 'a b'" → ["npx", "-y", "my-server", "--dir", "a b"]: words, with quotes for spaces. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

/** "KEY=value" (env) or "Name: value" (headers), one per line. */
function pairs(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(sep);
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Settings → MCP servers: each agent's servers, for all projects or one, with add, remove and on/off. */
export function McpCard({ api }: { api: Api }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState("");
  const [agents, setAgents] = useState<AgentMcp[] | null>(null);
  const [agent, setAgent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const brand = useAgents().brand;

  useEffect(() => {
    api.projects().then(setProjects, () => {});
  }, [api]);
  const load = useCallback(() => {
    api.mcp(project || undefined).then(
      (a) => {
        setAgents(a);
        setAgent((cur) => cur || a[0]?.agent || "");
      },
      (e: Error) => setError(e.message),
    );
  }, [api, project]);
  useEffect(load, [load]);

  const current = agents?.find((a) => a.agent === agent);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      load();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card mcp-card wide">
      <h2>MCP servers</h2>
      <p className="note">The tools your agents can reach. Changes go through each agent's own settings, as if you ran its <code>mcp</code> command, and apply to chats started after.</p>
      <div className="row">
        <label className="field mcp-project">
          <span>Project</span>
          <select value={project} onChange={(e) => (setProject(e.target.value), setAdding(false))}>
            <option value="">All projects (servers for every project)</option>
            {projects.map((p) => (
              <option key={p.project_dir} value={p.project_dir}>
                {p.name} · {shortPath(p.project_dir)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!agents ? (
        <div className="empty">Loading…</div>
      ) : !agents.length ? (
        <div className="empty">No installed agent has MCP settings Agenters can manage.</div>
      ) : (
        <>
          <div className="mcp-agents" role="tablist" aria-label="Agent">
            {agents.map((a) => (
              <button key={a.agent} role="tab" aria-selected={a.agent === agent} aria-label={a.displayName} title={a.displayName} onClick={() => (setAgent(a.agent), setAdding(false))}>
                <AgentGlyph brand={brand(a.agent)} size={22} />
                {a.servers.length > 0 && <span className="mcp-count">{a.servers.length}</span>}
              </button>
            ))}
          </div>
          {error && <div className="chat-error">{error}</div>}
          {current && (
            <>
              {current.error && <p className="note warn-text">Couldn't read {current.displayName}'s servers: {current.error}</p>}
              {current.servers.length === 0 && !current.error ? (
                <p className="note">No MCP servers for {current.displayName}{project ? " here" : ""}.</p>
              ) : (
                <ul className="mcp-list">
                  {current.servers.map((s) => (
                    <ServerRow
                      key={`${s.scope}:${s.name}`}
                      s={s}
                      scopeLabel={current.scopes.find((x) => x.id === s.scope)?.label ?? s.scope}
                      toggle={current.toggle}
                      busy={busy}
                      onToggle={() => act(() => api.setMcpEnabled(current.agent, s.name, !s.enabled, s.scope, project || undefined))}
                      onRemove={() => confirm(`Remove "${s.name}" from ${current.displayName}?`) && act(() => api.removeMcp(current.agent, s.name, s.scope, project || undefined))}
                    />
                  ))}
                </ul>
              )}
              {adding ? (
                <AddServer
                  a={current}
                  project={project}
                  busy={busy}
                  onCancel={() => setAdding(false)}
                  onAdd={async (spec, scope) => (await act(() => api.addMcp(current.agent, spec, scope, project || undefined))) && setAdding(false)}
                />
              ) : (
                <div className="row">
                  <button className="primary" onClick={() => setAdding(true)}>
                    Add a server to {current.displayName}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function ServerRow({ s, scopeLabel, toggle, busy, onToggle, onRemove }: { s: McpServer; scopeLabel: string; toggle: boolean; busy: boolean; onToggle: () => void; onRemove: () => void }) {
  const what = s.transport === "stdio" ? [s.command, ...(s.args ?? [])].filter(Boolean).join(" ") : s.url;
  return (
    <li className={`mcp-server ${s.enabled ? "" : "off"}`}>
      <span className="mcp-name">{s.name}</span>
      <span className="mcp-col" title={s.status}>{s.readOnly ? `${scopeLabel}${s.status && !s.enabled ? ` · ${s.status}` : ""}` : s.enabled ? scopeLabel : `${scopeLabel} · off`}</span>
      <span className="mcp-col">{s.transport === "stdio" ? "Command" : TRANSPORT_LABEL[s.transport]}</span>
      <span className="mcp-what" title={[what, ...(s.envKeys.length || s.headerKeys.length ? [`Keys: ${[...s.envKeys, ...s.headerKeys].join(", ")}`] : [])].join("\n")}>
        {what}
      </span>
      <div className="mcp-actions">
        {s.readOnly ? (
          <a className="mcp-manage" href="https://claude.ai/settings/connectors" target="_blank" rel="noopener noreferrer" title="Connectors are managed in your claude.ai account">
            Manage
          </a>
        ) : (
          <>
        {toggle && (
          <button className="ghost small" disabled={busy} onClick={onToggle} title="Turns this name on or off in every project">
            {s.enabled ? "Turn off" : "Turn on"}
          </button>
        )}
        <button className="ghost small danger" disabled={busy} onClick={onRemove}>
          Remove
        </button>
          </>
        )}
      </div>
    </li>
  );
}

function AddServer({ a, project, busy, onCancel, onAdd }: { a: AgentMcp; project: string; busy: boolean; onCancel: () => void; onAdd: (spec: McpServerSpec, scope: string) => void }) {
  const scopes = a.scopes.filter((s) => !s.readOnly && (!s.perProject || project));
  const [name, setName] = useState("");
  const [scope, setScope] = useState(scopes[0]?.id ?? "");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [env, setEnv] = useState("");
  const [headers, setHeaders] = useState("");
  const stdio = transport === "stdio";
  const words = splitCommand(command);
  const ready = !!name.trim() && !!scope && (stdio ? words.length > 0 : /^https?:\/\/\S+$/.test(url.trim()));

  return (
    <form
      className="sub-form mcp-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onAdd(stdio ? { name: name.trim(), transport, command: words[0], args: words.slice(1), env: pairs(env, "=") } : { name: name.trim(), transport, url: url.trim(), headers: a.headers ? pairs(headers, ":") : undefined }, scope);
      }}
    >
      <div className="row">
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="github" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}" required />
        </label>
        <label className="field">
          <span>Where</span>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            {scopes.map((s) => (
              <option key={s.id} value={s.id} title={s.description}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Type</span>
          <select value={transport} onChange={(e) => setTransport(e.target.value as McpTransport)}>
            {a.transports.map((t) => (
              <option key={t} value={t}>
                {TRANSPORT_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!project && a.scopes.some((s) => s.perProject) && <p className="note">Pick a project above to add a server to one project only.</p>}
      {stdio ? (
        <>
          <label className="field">
            <span>Command</span>
            <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-github" required />
          </label>
          <label className="field">
            <span>Environment (KEY=value, one per line)</span>
            <textarea className="mono" rows={2} value={env} onChange={(e) => setEnv(e.target.value)} placeholder="GITHUB_TOKEN=…" />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            <span>URL</span>
            <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" required />
          </label>
          {a.headers && (
            <label className="field">
              <span>Headers (Name: value, one per line)</span>
              <textarea className="mono" rows={2} value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder="Authorization: Bearer …" />
            </label>
          )}
        </>
      )}
      <p className="note">Values are saved in {a.displayName}'s own config, which isn't encrypted. Agenters never shows them again.</p>
      <div className="row">
        <button className="primary" type="submit" disabled={!ready || busy}>
          {busy ? "Adding…" : "Add server"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
