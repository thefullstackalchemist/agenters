import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { go } from "../routes";
import type { Api, ChatMessage, ScoutConversationSummary, ScoutInfo, ScoutKitInfo } from "../api";
import { useAgents } from "../agents";
import { Composer, setDraft } from "../chat/Composer";
import { Message } from "../chat/Message";
import { Steps } from "../chat/Steps";
import { Answered } from "../chat/Answered";
import { Working } from "../chat/Working";
import { resultsById, toItems } from "../chat/model";
import { shortPath, timeAgo } from "../format";
import { Markdown } from "../markdown";
import { extractFinding, handoffPrompt } from "./finding";
import { ScoutMark } from "./ScoutMark";
import { goScout } from "./routes";
import { PatrolsPanel } from "./Patrols";

type ScoutEvent = { type: string; message?: ChatMessage; text?: string; ok?: boolean; error?: string };

/** Ask a scout. Each conversation is fresh; past ones are listed for reference and can't be continued. */
export function ScoutView({ api, id, conversation }: { api: Api; id: string; conversation?: string }) {
  const [scout, setScout] = useState<ScoutInfo | null>(null);
  const [kits, setKits] = useState<ScoutKitInfo[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [past, setPast] = useState<ScoutConversationSummary[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [stream, setStream] = useState("");
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stderr, setStderr] = useState("");
  const conv = useRef<string | undefined>(conversation);
  const bottom = useRef<HTMLDivElement>(null);
  const brand = useAgents().brand(scout?.agent ?? "");

  const loadScout = useCallback(() => {
    api.scout(id).then(
      (r) => (setScout(r.scout), setMissing(r.missing), setPast(r.conversations)),
      (e: Error) => setError(e.message),
    );
  }, [api, id]);
  useEffect(() => {
    loadScout();
    api.scoutKits().then((k) => setKits(k.kits), () => {});
  }, [api, loadScout]);
  const kit = kits.find((k) => k.id === scout?.kit);

  const merge = (incoming: ChatMessage[]) => setMessages((list) => [...list, ...incoming.filter((m) => !list.some((x) => x.id === m.id))]);

  const loadConversation = useCallback(
    (cid: string) =>
      api.scoutConversation(id, cid).then(
        (r) => (merge(r.messages), setActive(r.summary.active), setBusy(r.busy)),
        (e: Error) => setError(e.message),
      ),
    [api, id],
  );

  // Route change: open a past conversation, or start blank.
  useEffect(() => {
    if (conversation && conversation === conv.current && messages.length) return; // we just started it
    conv.current = conversation;
    setMessages([]);
    setStream("");
    setError(null);
    setStderr("");
    setBusy(false);
    setActive(false);
    if (conversation) void loadConversation(conversation);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation, loadConversation]);

  useEffect(
    () =>
      api.subscribe((type, data) => {
        const d = data as { conversationId?: string; event?: ScoutEvent };
        if (type !== "scout" || !d.event || d.conversationId !== conv.current) return;
        const ev = d.event;
        if (ev.type === "message" && ev.message) {
          merge([ev.message]);
          if (ev.message.role === "assistant" && ev.message.blocks.some((b) => b.type === "text")) setStream("");
        } else if (ev.type === "delta") setStream((s) => s + (ev.text ?? ""));
        else if (ev.type === "turn_end") {
          setBusy(false);
          setStream("");
          if (ev.ok === false && ev.error) setError(ev.error);
        } else if (ev.type === "stderr") setStderr((s) => (s + (ev.text ?? "")).slice(-2000));
        else if (ev.type === "ended") {
          setActive(false);
          setBusy(false);
          setStream("");
          loadScout();
        }
      }),
    [api, loadScout],
  );

  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [messages.length, stream, busy]);

  async function ask(text: string) {
    setError(null);
    setStderr("");
    setBusy(true);
    try {
      const continuing = active ? conv.current : undefined;
      const r = await api.askScout(id, text, continuing);
      if (!continuing) {
        conv.current = r.conversationId;
        setActive(true);
        goScout.view(id, r.conversationId);
        loadScout();
      }
      await loadConversation(r.conversationId); // picks up anything sent before we knew the id
    } catch (e) {
      setBusy(false);
      setError((e as Error).message);
      throw e;
    }
  }

  const results = useMemo(() => resultsById(messages), [messages]);
  const items = useMemo(() => toItems(messages), [messages]);
  const lastText = [...items].reverse().find((i) => i.kind === "text");
  const finding = !busy && lastText?.kind === "text" ? extractFinding(lastText.text) : null;
  const ended = !!conv.current && !active && messages.length > 0;

  if (!scout) return <div className="empty">{error ?? "Loading…"}</div>;

  return (
    <div className="scout-view" style={{ "--agent-color": kit?.color ?? brand.color } as CSSProperties}>
      <header className="scout-head">
        <ScoutMark kit={kit} size={32} />
        <div className="scout-title">
          <h1>{scout.name}</h1>
          <small className="muted">
            Read-only · {shortPath(scout.project)} · fresh every conversation
          </small>
        </div>
        <button onClick={() => goScout.view(id)} disabled={!conv.current}>
          New conversation
        </button>
        <button className="ghost" onClick={() => goScout.edit(id)}>
          Edit
        </button>
      </header>

      <div className="scout-body">
        <aside className="scout-history" aria-label="Past conversations">
          <PatrolsPanel api={api} scoutId={id} disabled={missing.length > 0} />
          <h3>Log</h3>
          <p className="muted small">For you to look back at. Scouts never see it.</p>
          {past.length === 0 && <p className="muted small">No conversations yet.</p>}
          <ul>
            {past.map((c) => (
              <li key={c.id}>
                <button className={c.id === conv.current ? "on" : ""} onClick={() => goScout.view(id, c.id)}>
                  <span>{c.title || "Untitled"}</span>
                  <small>
                    {c.active ? "● open · " : ""}
                    {timeAgo(c.startedAt)}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="chat">
          <div className="chat-scroll">
            {missing.length > 0 && (
              <div className="banner warn">
                Finish setting up this scout: {missing.join(", ")} missing. <button className="link" onClick={() => goScout.edit(id)}>Edit</button>
              </div>
            )}
            {messages.length === 0 && !busy && (
              <div className="empty scout-empty">
                <ScoutMark kit={kit} size={40} />
                <p>
                  Ask {scout.name} anything about {shortPath(scout.project)}
                  {kit && kit.id !== "custom" ? ` and your ${kit.name} data` : ""}. It starts with no memory of earlier conversations.
                </p>
              </div>
            )}
            {items.map((it, n) =>
              it.kind === "msg" ? (
                <Message key={it.m.id} m={it.m} results={results} />
              ) : it.kind === "text" ? (
                <div key={it.key} className="msg assistant">
                  <Markdown text={it.text} />
                </div>
              ) : it.kind === "ask" ? (
                <Answered key={it.key} tool={it.tool} result={results.get(it.tool.id)} live={busy && n === items.length - 1} />
              ) : (
                <Steps key={it.key} tools={it.tools} thinking={it.thinking} results={results} live={busy && n === items.length - 1} />
              ),
            )}
            {stream && (
              <div className="msg assistant">
                <Markdown text={stream} />
                <span className="caret" />
              </div>
            )}
            {busy && !stream && <Working brand={brand} waiting={false} />}
            {finding && (
              <div className="finding">
                <strong>Finding</strong>
                <span>Hand it to a coding agent in a new chat. It will be asked to verify the finding before changing anything.</span>
                <button
                  className="primary"
                  onClick={() => {
                    setDraft("new-chat", handoffPrompt(scout.name, finding));
                    go.newChat(scout.project);
                  }}
                >
                  Hand off…
                </button>
              </div>
            )}
            {error && <div className="chat-error">{error}</div>}
            {stderr && !busy && <pre className="chat-stderr">{stderr}</pre>}
            <div ref={bottom} />
          </div>
          {ended ? (
            <div className="terminal-banner muted">
              This conversation has ended. <button className="link" onClick={() => goScout.view(id)}>Start a new one</button>
            </div>
          ) : (
            <Composer
              busy={busy}
              onSend={(t) => ask(t)}
              onStop={() => conv.current && api.scoutAction(id, conv.current, "interrupt")}
              placeholder={active ? `Follow up with ${scout.name}…` : `Ask ${scout.name}…`}
              draftKey={`scout-${id}`}
            />
          )}
          {active && (
            <div className="scout-end">
              <button className="link" onClick={() => conv.current && api.scoutAction(id, conv.current, "stop")}>
                End conversation
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
