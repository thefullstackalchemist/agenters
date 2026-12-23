import { useState } from "react";
import type { ChatMessage } from "../api";
import { Markdown, linkify } from "../markdown";
import { clock } from "../format";
import { parseSpecial, type Special, type ToolResult } from "./model";
import { Thinking, ToolCard } from "./Steps";
import { splitShellContext } from "./ChatExtras";
import { ImageStrip } from "./Images";

export function Message({ m, results }: { m: ChatMessage; results: Map<string, ToolResult> }) {
  if (m.role === "user") {
    const texts = m.blocks.filter((b) => b.type === "text") as { text: string }[];
    const imgs = m.blocks.filter((b) => b.type === "image") as { src?: string; ref?: string; mediaType?: string }[];
    if (!texts.length && !imgs.length) return null; // tool results render inside their tool card
    const joined = texts.map((t) => t.text).join("\n");
    const special = !imgs.length ? parseSpecial(joined) : null;
    // A message sent with "!" command outputs after it: the words, then a chip naming the commands.
    const { words, commands: shellCmds } = special ? { words: joined, commands: [] } : splitShellContext(joined);
    if (special === "hide") return null;
    if (special) return <SpecialMessage s={special} ts={m.ts} />;
    // Typed while the agent was working: it reached the agent mid-turn, so it sits inline where it landed.
    if (m.aside)
      return (
        <div className="msg aside" title="Sent while the agent was working">
          <span className="aside-tag">Sent while working</span>
          <UserText text={texts.map((t) => t.text).join("\n")} />
          {m.ts && <time className="msg-time">{clock(m.ts)}</time>}
        </div>
      );
    return (
      <div className="msg user">
        {imgs.length > 0 && (
          <div className="msg-images">
            {imgs.map((im, i) => (im.src ? <img key={i} src={im.src} alt="attached" /> : !im.ref ? <span key={i} className="img-chip">🖼 image</span> : null))}
            <ImageStrip images={imgs.flatMap((im) => (!im.src && im.ref ? [{ ref: im.ref, mediaType: im.mediaType }] : []))} />
          </div>
        )}
        {texts.length > 0 && <UserText text={words} />}
        {shellCmds.length > 0 && (
          <span className="cmd-chip" title="Sent with this message">
            + output of {shellCmds.map((c) => `!${c}`).join(", ")}
          </span>
        )}
        {m.ts && <time className="msg-time">{clock(m.ts)}</time>}
      </div>
    );
  }
  return (
    <div className="msg assistant">
      {m.blocks.map((b, i) => {
        if (b.type === "text") return <Markdown key={i} text={b.text} />;
        if (b.type === "thinking") return <Thinking key={i} text={b.text} />;
        if (b.type === "tool_use") return <ToolCard key={i} t={b} result={results.get(b.id)} />;
        return null;
      })}
    </div>
  );
}

/** `!` shell commands as a terminal block, `/` commands as a chip. */
function SpecialMessage({ s, ts }: { s: Special; ts?: string }) {
  if (s.kind === "notice")
    return (
      <div className="msg notice" role="note">
        <span className="notice-pill">
          <span className="notice-label">{s.label}</span>
          {s.summary && <span> · {s.summary}</span>}
          {ts && <time> · {clock(ts)}</time>}
        </span>
        {s.detail && (
          <details>
            <summary>Details</summary>
            <pre>{s.detail}</pre>
          </details>
        )}
      </div>
    );
  if (s.kind === "shell")
    return (
      <div className="msg user special">
        <div className="term">
          {s.command !== undefined && (
            <div className="term-cmd">
              <span className="term-prompt">!</span> {s.command.trim()}
            </div>
          )}
          {s.stdout?.trim() && <pre className="term-out">{s.stdout.trim()}</pre>}
          {s.stderr?.trim() && <pre className="term-out err">{s.stderr.trim()}</pre>}
          {s.command === undefined && !s.stdout?.trim() && !s.stderr?.trim() && <div className="term-quiet">(no output)</div>}
        </div>
        {ts && <time className="msg-time">{clock(ts)}</time>}
      </div>
    );
  return (
    <div className="msg user special">
      {s.name ? (
        <span className="cmd-chip">
          {s.name}
          {s.args && <span className="cmd-args"> {s.args}</span>}
        </span>
      ) : s.output ? (
        <div className="cmd-output">{s.output}</div>
      ) : null}
    </div>
  );
}

/** Long messages fold: past FOLD_OVER words, only the first FOLD_TO show, with a button to expand. */
const FOLD_OVER = 60;
const FOLD_TO = 50;

function UserText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const words = [...text.matchAll(/\S+/g)];
  const cut = words.length > FOLD_OVER ? words[FOLD_TO - 1]!.index! + words[FOLD_TO - 1]![0].length : undefined;
  return (
    <div className="bubble">
      {linkify(cut === undefined || open ? text : `${text.slice(0, cut)}…`)}
      {cut !== undefined && (
        <button className="fold" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : `Show more · ${words.length - FOLD_TO} more words`}
        </button>
      )}
    </div>
  );
}
