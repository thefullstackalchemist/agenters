import { useEffect, useState, type ReactNode } from "react";
import { ACTIVITY_LABEL, eventBranch, isActive } from "@agenters/shared";
import { go } from "./routes";
import type { Api, HandoffTargets, RemoteEvent } from "./api";
import { AgentMark, useAgents } from "./agents";
import { setDraft } from "./chat/Composer";
import { shortPath } from "./format";

type Pushed = { branch: string; prUrl?: string };
type Chat = HandoffTargets["chats"][number];

/**
 * "Fix…": send the task to a new chat (pick the agent; an isolated copy or your own folder) or to one of your
 * chats in this repo. Nothing is sent until you've read the task: a new chat opens with it as a draft, a chat
 * you picked shows it here to edit first. Warns when the work would land on another branch than the event's,
 * or where an agent is already working. Shared by Activity events and patrol beacons.
 */
export function HandoffControls(props: {
  verb: string;
  /** "Handed off · …" once prepared. */
  handedOff?: string;
  /** Shown when the isolated copy has something to push. */
  pushLabel?: string;
  pushedTo?: string;
  noPushReason?: string;
  isolatedHelp: ReactNode;
  folderHelp: ReactNode;
  /** Extra fields above the choice (e.g. which local clone). */
  fields?: ReactNode;
  canPrepare?: boolean;
  prepare: (isolated: boolean) => Promise<{ cwd: string; prompt: string }>;
  push?: () => Promise<Pushed>;
  /** The branch the work belongs on, for the warnings. */
  branch?: string;
  /** Your chats this can go to, and the chosen folder's state (Activity events only). */
  targets?: HandoffTargets | null;
  prepareForChat?: (sessionId: string) => Promise<{ prompt: string }>;
  sendToChat?: (sessionId: string, text: string) => Promise<void>;
}) {
  const agents = useAgents();
  const chatAgents = agents.list.filter((a) => a.capabilities.chat);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>("new"); // "new" or a chat's id
  const [agentId, setAgentId] = useState<string | undefined>();
  const [isolated, setIsolated] = useState(true);
  const [message, setMessage] = useState<string | null>(null); // the task, for a chat you picked
  const [busy, setBusy] = useState<"prepare" | "push" | "send" | null>(null);
  const [pushed, setPushed] = useState<Pushed | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!chatAgents.length) return null;
  const agent = chatAgents.find((a) => a.id === agentId) ?? chatAgents[0]!;
  const chats = props.targets?.chats ?? [];
  const chat = chats.find((c) => c.id === target);
  const run = async (what: "prepare" | "push" | "send", fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const pushedTo = pushed?.branch ?? props.pushedTo;
  const useIsolated = () => (setTarget("new"), setIsolated(true), setMessage(null));
  const nameOf = (id: string) => agents.get(id)?.displayName ?? id;

  return (
    <div className="handoff">
      <div className="row">
        <button className="primary" onClick={() => setOpen(!open)} aria-expanded={open}>
          {props.handedOff ? "Hand off again…" : `${props.verb}…`}
        </button>
        {props.handedOff && <span className="muted small">Handed off · {props.handedOff}</span>}
        {props.push && props.pushLabel && !pushedTo && (
          <button disabled={!!busy} onClick={() => run("push", async () => setPushed(await props.push!()))}>
            {busy === "push" ? "Pushing…" : props.pushLabel}
          </button>
        )}
        {pushedTo && <span className="ok-text">Pushed to {pushedTo}</span>}
        {pushed?.prUrl && (
          <a href={pushed.prUrl} target="_blank" rel="noreferrer">
            Open a PR →
          </a>
        )}
        {props.noPushReason && <span className="muted small">{props.noPushReason}</span>}
      </div>
      {error && <div className="chat-error">{error}</div>}
      {open && (
        <div className="form sub-form">
          {props.fields}
          {props.targets && (
            <label className="field">
              <span>Send to</span>
              <select value={target} onChange={(e) => (setTarget(e.target.value), setMessage(null))}>
                <option value="new">A new chat</option>
                {chats.length > 0 && (
                  <optgroup label="Your chats in this repo">
                    {chats.map((c) => (
                      <option key={c.id} value={c.id} disabled={c.inTerminal}>
                        {c.name ?? "Untitled chat"} · {nameOf(c.agent)}
                        {c.branch ? ` · ${c.branch}` : ""}
                        {c.inTerminal ? " (open in a terminal)" : isActive(c.activity) ? ` · ${ACTIVITY_LABEL[c.activity]}` : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          )}

          {chat ? (
            <ChatTarget chat={chat} branch={props.branch} agentName={nameOf(chat.agent)} onIsolated={useIsolated} />
          ) : (
            <>
              {chatAgents.length > 1 && (
                <label className="field">
                  <span>Agent</span>
                  <select value={agent.id} onChange={(e) => setAgentId(e.target.value)}>
                    {chatAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="check">
                <input type="radio" checked={isolated} onChange={() => setIsolated(true)} />
                <span>
                  <strong>Isolated copy (recommended).</strong> {props.isolatedHelp}
                </span>
              </label>
              <label className="check">
                <input type="radio" checked={!isolated} onChange={() => setIsolated(false)} />
                <span>
                  <strong>Work in my folder as-is.</strong> {props.folderHelp}
                </span>
              </label>
              {!isolated && <FolderWarning folder={props.targets?.folder ?? null} branch={props.branch} nameOf={nameOf} onIsolated={useIsolated} />}
            </>
          )}

          {chat && message !== null ? (
            <>
              <label className="field">
                <span>The task (edit before sending)</span>
                <textarea className="handoff-message" rows={10} value={message} onChange={(e) => setMessage(e.target.value)} />
              </label>
              <div className="row">
                <button
                  className="primary"
                  disabled={!!busy || !message.trim()}
                  onClick={() => run("send", async () => void (await props.sendToChat!(chat.id, message.trim()), go.session(chat.id)))}
                >
                  {busy === "send" ? "Sending…" : `Send to ${nameOf(chat.agent)}`}
                </button>
                <button className="ghost" onClick={() => setMessage(null)}>
                  Back
                </button>
              </div>
            </>
          ) : (
            <div className="row">
              <button
                className="primary"
                disabled={!!busy || (!chat && props.canPrepare === false)}
                onClick={() =>
                  run("prepare", async () => {
                    if (chat) return setMessage((await props.prepareForChat!(chat.id)).prompt);
                    const r = await props.prepare(isolated);
                    setDraft("new-chat", r.prompt);
                    go.newChat(r.cwd, agent.id);
                  })
                }
              >
                {busy === "prepare" ? "Preparing…" : chat ? "Prepare message" : "Prepare chat"}
              </button>
              <button className="ghost" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <span className="muted small">You'll see the task before anything is sent.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A chat you picked: what it's doing, and warnings when it's busy or on another branch. */
function ChatTarget({ chat, branch, agentName, onIsolated }: { chat: Chat; branch?: string; agentName: string; onIsolated: () => void }) {
  const otherBranch = !!branch && !!chat.branch && chat.branch !== branch;
  const working = isActive(chat.activity);
  return (
    <div className="handoff-target">
      <p className="muted small">
        <AgentMark agent={chat.agent} activity={chat.activity} size={13} /> {agentName} · {ACTIVITY_LABEL[chat.activity]}
        {chat.cwd && <> · {shortPath(chat.cwd)}</>}
        {chat.branch && (
          <>
            {" "}
            on <code>{chat.branch}</code>
          </>
        )}
      </p>
      {otherBranch && (
        <div className="banner warn">
          This chat's folder is on <code>{chat.branch}</code>, but this is about <code>{branch}</code>.
          {working ? ` ${agentName} is working there right now; switching branches would pull its work out from under it.` : " The agent would have to switch branches first."}{" "}
          A new chat in an isolated copy (a variant) of <code>{branch}</code> is safer.{" "}
          <button className="ghost" onClick={onIsolated}>
            Use an isolated copy
          </button>
        </div>
      )}
      {!otherBranch && working && <div className="banner warn">{agentName} is working in this chat right now: it gets this after its current turn.</div>}
    </div>
  );
}

/** Working in your own folder: warn when it's on another branch, or an agent is working there. */
function FolderWarning({ folder, branch, nameOf, onIsolated }: { folder: HandoffTargets["folder"]; branch?: string; nameOf: (id: string) => string; onIsolated: () => void }) {
  if (!folder) return null;
  const otherBranch = !!branch && !!folder.branch && folder.branch !== branch;
  const busy = folder.working[0];
  if (!otherBranch && !busy) return null;
  return (
    <div className="banner warn">
      {otherBranch && (
        <>
          Your folder is on <code>{folder.branch}</code>, but this is about <code>{branch}</code>.{" "}
        </>
      )}
      {busy && (
        <>
          {nameOf(busy.agent)} is already working in this folder ({busy.name ?? "a chat"})
          {otherBranch ? ": switching branches there would pull its work out from under it." : ": two agents in one folder can trip over each other."}{" "}
        </>
      )}
      Use an isolated copy (a variant) instead.{" "}
      <button className="ghost" onClick={onIsolated}>
        Use an isolated copy
      </button>
    </div>
  );
}

const VERB: Partial<Record<RemoteEvent["type"], string>> = { "ci.failed": "Fix", "pr.comment": "Address", "pr.review": "Address", "pr.conflict": "Resolve" };

/** On an Activity row: hand a failed pipeline, review comment or conflict to an agent. */
export function HandoffActions({ api, e }: { api: Api; e: RemoteEvent }) {
  const [folder, setFolder] = useState("");
  const [targets, setTargets] = useState<HandoffTargets | null>(null);
  const verb = VERB[e.type];
  useEffect(() => {
    if (!verb || e.self) return;
    let live = true;
    api.handoffTargets(e.id, folder.trim()).then((t) => live && setTargets(t), () => {});
    return () => void (live = false);
  }, [api, e.id, e.self, verb, folder]);
  if (!verb || e.self) return null;
  const h = e.handoff;
  if (h?.auto && h.variantId) return <AutoFixStatus api={api} e={e} />;
  const branch = eventBranch(e);
  return (
    <HandoffControls
      verb={verb}
      handedOff={h && (h.toChat ? "sent to a chat" : `${h.worktree ? "isolated copy" : "your folder"} ${shortPath(h.cwd)}`)}
      pushLabel={h?.worktree && h.pushTo ? `Push to ${h.pushTo}` : undefined}
      pushedTo={h?.pushedAt ? h.pushTo : undefined}
      noPushReason={h?.noPushReason}
      fields={<ClonePicker api={api} e={e} folder={folder} setFolder={setFolder} />}
      canPrepare={!!folder.trim()}
      isolatedHelp={
        <>
          Agenters makes a separate git worktree of <code>{branch}</code>; your checkout and uncommitted work stay untouched. You push the result from here.
        </>
      }
      folderHelp="The agent works in your checkout and asks before switching branches."
      prepare={(isolated) => api.prepareHandoff(e.id, { folder: folder.trim(), isolated })}
      push={() => api.pushHandoff(e.id)}
      branch={branch}
      targets={targets}
      prepareForChat={(sessionId) => api.prepareHandoff(e.id, { sessionId })}
      sendToChat={async (sessionId, text) => void (await api.chat({ sessionId, text }))}
    />
  );
}

/** Which local clone of the event's repo to use: found among projects by git remote, or typed in. */
function ClonePicker({ api, e, folder, setFolder }: { api: Api; e: RemoteEvent; folder: string; setFolder: (f: string) => void }) {
  const [clones, setClones] = useState<{ path: string; remote: string }[] | null>(null);
  useEffect(() => {
    api.eventClones(e.id).then(
      (r) => (setClones(r.clones), setFolder(r.remembered ?? r.clones[0]?.path ?? "")),
      () => setClones([]),
    );
  }, [api, e.id, setFolder]);
  const known = clones?.some((c) => c.path === folder);
  return (
    <label className="field">
      <span>Your clone of {e.repo}</span>
      {clones && clones.length > 0 && (
        <select value={known ? folder : "__other"} onChange={(x) => setFolder(x.target.value === "__other" ? "" : x.target.value)}>
          {clones.map((c) => (
            <option key={c.path} value={c.path}>
              {shortPath(c.path)}
            </option>
          ))}
          <option value="__other">Another folder…</option>
        </select>
      )}
      {!known && <input className="mono" value={folder} onChange={(x) => setFolder(x.target.value)} placeholder="/Users/you/code/repo" />}
      {clones?.length === 0 && <small className="help">No project in Agenters is a clone of {e.repo} yet. Enter the folder where you cloned it.</small>}
    </label>
  );
}

/** An event a repo patrol is fixing in a variant: open the chat, then push and converge. */
function AutoFixStatus({ api, e }: { api: Api; e: RemoteEvent }) {
  const h = e.handoff!;
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="handoff">
      <div className="row">
        <span className="auto-tag">Auto-fix</span>
        <span className="muted small">
          in a variant of <code>{h.pushTo}</code>
        </span>
        {h.sessionId && <a href={`#/s/${encodeURIComponent(h.sessionId)}`}>Open the chat →</a>}
        {state === "done" ? (
          <span className="ok-text">Pushed to {h.pushTo} and converged</span>
        ) : (
          <button
            disabled={state === "busy"}
            onClick={async () => {
              setState("busy");
              setError(null);
              try {
                await api.convergeVariant(h.variantId!, true);
                setState("done");
              } catch (err) {
                setError((err as Error).message);
                setState("idle");
              }
            }}
          >
            {state === "busy" ? "Pushing…" : `Push to ${h.pushTo} & converge`}
          </button>
        )}
      </div>
      {error && <div className="chat-error">{error}</div>}
    </div>
  );
}
