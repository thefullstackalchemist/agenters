import { useEffect, useState } from "react";
import type { Api, Project } from "./api";
import { Composer } from "./chat/Composer";
import { shortPath } from "./format";
import { go } from "./routes";
import { useStoredString } from "./storage";
import { useAgents } from "./agents";
import { goVariant } from "./VariantProgress";

const IGNORED_KEY = "agenters.variant.withIgnored";

/** Start a brand-new conversation in a project folder. */
export function NewChat({ api, projects, project, agent: initialAgent }: { api: Api; projects: Project[]; project: string | null; agent?: string }) {
  const [cwd, setCwd] = useState(project ?? projects[0]?.project_dir ?? "");
  const [custom, setCustom] = useState(!!project && !projects.some((p) => p.project_dir === project));
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const chatAgents = useAgents().list.filter((a) => a.capabilities.chat);
  const [agentId, setAgentId] = useState<string | undefined>(initialAgent);
  const agent = chatAgents.find((a) => a.id === agentId) ?? chatAgents[0];
  const name = agent?.displayName ?? "The agent";
  const [mode, setMode] = useState<string | undefined>();
  const [asVariant, setAsVariant] = useState(false);
  const [branch, setBranch] = useState("");
  const [from, setFrom] = useState("");
  const [ignored, setIgnored] = useStoredString(IGNORED_KEY);
  const withIgnored = ignored === "1";
  const chooseIgnored = (on: boolean) => setIgnored(on ? "1" : "0");
  const [branches, setBranches] = useState<{ current?: string; branches: string[] } | null>(null);
  useEffect(() => {
    setBranches(null);
    if (asVariant && cwd) api.variantBranches(cwd).then(setBranches, () => setBranches(null));
  }, [api, asVariant, cwd]);
  const fromName = from.trim();
  // Only a hint: a branch that was never fetched isn't listed; the daemon checks the remote before copying.
  const unknownFrom = !!fromName && !!branches && !branches.branches.some((b) => b === fromName || `origin/${b}` === fromName);

  useEffect(() => {
    if (!starting) return;
    // Wait for the daemon to report the new session id, then open it.
    return api.subscribe((type, data) => {
      const d = data as { runKey?: string; sessionId?: string; event?: { type: string; text?: string } };
      if (type !== "chat" || d.runKey !== starting) return;
      if (d.sessionId) go.session(d.sessionId);
      else if (d.event?.type === "exit") setError(`${name} exited before the chat started. Check that it works and you're logged in, in a terminal.`);
      else if (d.event?.type === "stderr" && d.event.text) setError(d.event.text);
    });
  }, [api, starting, name]);

  return (
    <article className="detail new-chat">
      <button className="back" onClick={go.home}>
        ← Sessions
      </button>
      <h1>New chat</h1>
      <label className="field">
        <span>Folder</span>
        {custom ? (
          <input className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/Users/you/code/project" autoFocus />
        ) : (
          <select value={cwd} onChange={(e) => (e.target.value === "__custom" ? (setCustom(true), setCwd("")) : setCwd(e.target.value))}>
            {projects.map((p) => (
              <option key={p.project_dir} value={p.project_dir}>
                {p.name}: {shortPath(p.project_dir)}
              </option>
            ))}
            <option value="__custom">Another folder…</option>
          </select>
        )}
      </label>
      {chatAgents.length > 1 && (
        <label className="field">
          <span>Agent</span>
          <select value={agent?.id} onChange={(e) => setAgentId(e.target.value)}>
            {chatAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="check variant-opt">
        <input type="checkbox" checked={asVariant} onChange={(e) => setAsVariant(e.target.checked)} />
        <span>
          <strong>Run in a new variant.</strong> A separate copy of the project on its own branch, so this chat can work in parallel with others. It's listed under this project; converge it when you're done.
        </span>
      </label>
      {asVariant && (
        <div className="row variant-fields">
          <label className="field">
            <span>New branch</span>
            <input className="mono" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="fix/login-redirect" />
          </label>
          <label className="field">
            <span>Start from</span>
            <input
              className="mono"
              list="variant-from-branches"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              placeholder={branches?.current ? `current commit (on ${branches.current})` : "current commit"}
            />
            <datalist id="variant-from-branches">
              {branches?.branches.map((b) => <option key={b} value={b} />)}
            </datalist>
          </label>
        </div>
      )}
      {asVariant && (
        <label className="check variant-opt">
          <input type="checkbox" checked={withIgnored} onChange={(e) => chooseIgnored(e.target.checked)} />
          <span>
            <strong>Copy ignored files</strong> (node_modules, .env, builds). Slower for large projects, but the copy runs without reinstalling. Off: only what git tracks, and {name} installs what it needs.
          </span>
        </label>
      )}
      {asVariant && unknownFrom && (
        <div className="banner warn small">
          No branch “{fromName}” in this project. If it's only on the remote, it's checked when you start; otherwise fix the start branch.
        </div>
      )}
      <p className="note">{name} runs in this folder with your usual login, settings and MCP servers. Permission prompts appear here as Approve / Deny.</p>
      {starting && !error && <div className="chat-working">Starting {name}…</div>}
      {error && <div className="chat-error">{error}</div>}
      <div className="new-chat-composer">
        <Composer draftKey="new-chat"
          mode={agent ? { modes: agent.modes ?? [], value: mode ?? agent.modes?.[0]?.id ?? "default", onChange: setMode } : undefined}
          busy={!!starting && !error}
          autoFocus
          placeholder={`What should ${name} do?`}
          onSend={async (text, images) => {
            setError(null);
            if (!cwd.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(cwd)) {
              setError("Pick a folder (an absolute path).");
              throw new Error("no folder");
            }
            try {
              const imgs = images.map((i) => ({ mediaType: i.mediaType, data: i.data }));
              if (asVariant) {
                // The copy is made in the background and the chat starts by itself; follow it on its page.
                if (!branch.trim()) throw new Error("Name the variant's branch.");
                const v = await api.createVariant({ project: cwd, branch: branch.trim(), from: fromName || undefined, withIgnored, chat: { agent: agent?.id, text, images: imgs, mode } });
                return void goVariant(v.id);
              }
              const r = await api.chat({ cwd, agent: agent?.id, text, images: imgs, mode });
              setStarting(r.runKey);
            } catch (e) {
              setError((e as Error).message);
              throw e;
            }
          }}
        />
      </div>
    </article>
  );
}
