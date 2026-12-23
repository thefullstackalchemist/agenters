/**
 * Reads Claude Code transcripts from ~/.claude/projects/<project>/<session-id>.jsonl.
 *
 * The location is documented (https://code.claude.com/docs/en/sessions); the line format is internal
 * and may change between Claude Code versions. This reader is therefore tolerant: it only relies on
 * `type: "user" | "assistant"` lines with an API-style `message`, plus `ai-title` for a title, and
 * skips anything it doesn't recognise.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChatAttachment, ChatBlock, ChatMessage, HistorySession, ImageRef } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { claudeConfigDir } from "./paths.js";
import { AGENT_ID, isCommandRecord } from "./normalize.js";

export function projectsDir(): string {
  return path.join(claudeConfigDir(), "projects");
}

/** Directory name Claude Code uses for a project: non-alphanumerics replaced by "-". */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  session: HistorySession;
}
const cache = new Map<string, CacheEntry>();

function readSlice(file: string, start: number, length: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function parseLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object") out.push(o);
    } catch {
      /* partial line at a slice boundary */
    }
  }
  return out;
}


/** Summarise one transcript from its first and last chunks (fast for multi-MB files). */
function summarize(file: string, st: fs.Stats): HistorySession | undefined {
  const HEAD = 64 * 1024;
  const TAIL = 256 * 1024;
  const head = parseLines(readSlice(file, 0, Math.min(HEAD, st.size)));
  const tail = st.size > HEAD ? parseLines(readSlice(file, Math.max(0, st.size - TAIL), Math.min(TAIL, st.size))) : head;
  const all = [...head, ...tail];
  const withSession = all.find((o) => typeof o.sessionId === "string");
  const id = (withSession?.sessionId as string | undefined) ?? path.basename(file, ".jsonl");
  const firstMsg = head.find((o) => (o.type === "user" || o.type === "assistant") && typeof o.timestamp === "string");
  if (!firstMsg && !all.some((o) => o.type === "user")) return undefined; // empty / metadata-only file
  const lastTs = [...tail].reverse().find((o) => typeof o.timestamp === "string")?.timestamp as string | undefined;
  const title = [...all].reverse().find((o) => o.type === "ai-title" && typeof o.aiTitle === "string")?.aiTitle as string | undefined;
  const firstPrompt = head.find((o) => {
    const c = (o.message as { content?: unknown } | undefined)?.content;
    return o.type === "user" && !o.isMeta && typeof c === "string" && !isCommandRecord(c);
  });
  // Nothing said and nothing answered (e.g. just `/clear`): not a chat.
  if (!title && !firstPrompt && !all.some((o) => o.type === "assistant")) return undefined;
  const cwd = (all.find((o) => typeof o.cwd === "string")?.cwd as string | undefined) ?? undefined;
  const branch = ([...tail].reverse().find((o) => typeof o.gitBranch === "string")?.gitBranch as string | undefined) ?? undefined;
  const promptText = (firstPrompt?.message as { content?: string } | undefined)?.content;
  return {
    agent: AGENT_ID,
    externalSessionId: id,
    cwd: cwd ? toStoredPath(cwd) : undefined,
    title: title ?? (promptText ? promptText.replace(/\s+/g, " ").trim().slice(0, 80) : undefined),
    gitBranch: branch,
    startedAt: (firstMsg?.timestamp as string | undefined) ?? new Date(st.birthtimeMs || st.mtimeMs).toISOString(),
    lastActivityAt: lastTs ?? new Date(st.mtimeMs).toISOString(),
    transcriptPath: toStoredPath(file),
  };
}

export function listHistorySessions(root = projectsDir()): HistorySession[] {
  const out: HistorySession[] = [];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = path.join(root, d);
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const file = path.join(dir, f);
      try {
        const st = fs.statSync(file);
        const hit = cache.get(file);
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          out.push(hit.session);
          continue;
        }
        const s = summarize(file, st);
        if (s) {
          cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, session: s });
          out.push(s);
        }
      } catch {
        /* unreadable file: skip */
      }
    }
  }
  return out.sort((a, b) => ((a.lastActivityAt ?? "") < (b.lastActivityAt ?? "") ? 1 : -1));
}

export function findTranscript(externalSessionId: string, root = projectsDir()): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(externalSessionId)) return undefined;
  for (const [file, entry] of cache) if (entry.session.externalSessionId === externalSessionId && fs.existsSync(file)) return file;
  try {
    for (const d of fs.readdirSync(root)) {
      const file = path.join(root, d, `${externalSessionId}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  } catch {
    /* no projects dir */
  }
  return undefined;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text" ? String((c as { text?: unknown }).text ?? "") : ""))
      .filter(Boolean)
      .join("\n");
  return "";
}

type RawImage = { type?: string; source?: { type?: string; media_type?: string; data?: string } };

/** The images of one message's content, in order: attached ones and those inside tool results. */
function imagesIn(content: unknown): RawImage[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((c: Record<string, unknown>) =>
    c?.type === "image" ? [c as RawImage] : c?.type === "tool_result" && Array.isArray(c.content) ? (c.content as RawImage[]).filter((x) => x?.type === "image") : [],
  );
}

/**
 * Convert one API-style message ({role, content}) into ChatBlocks. Shared with the live chat stream.
 * With the transcript line's uuid, images get a `ref` ("<uuid>/<n>") that readClaudeImage resolves.
 */
export function toBlocks(content: unknown, uuid?: string): ChatBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: ChatBlock[] = [];
  let n = 0;
  const ref = (img: RawImage): ImageRef | undefined => {
    const r = uuid ? `${uuid}/${n}` : undefined;
    n++;
    return r ? { ref: r, mediaType: img.source?.media_type } : undefined;
  };
  for (const raw of content) {
    const c = raw as Record<string, unknown>;
    switch (c?.type) {
      case "text":
        if (typeof c.text === "string" && c.text) blocks.push({ type: "text", text: c.text });
        break;
      case "thinking":
        if (typeof c.thinking === "string" && c.thinking) blocks.push({ type: "thinking", text: c.thinking });
        break;
      case "tool_use":
        blocks.push({ type: "tool_use", id: String(c.id ?? ""), name: String(c.name ?? "tool"), input: c.input ?? {} });
        break;
      case "tool_result": {
        const images = imagesIn([c]).flatMap((i) => ref(i) ?? []);
        blocks.push({ type: "tool_result", toolUseId: String(c.tool_use_id ?? ""), content: textOf(c.content), isError: c.is_error === true, ...(images.length ? { images } : {}) });
        break;
      }
      case "image":
        blocks.push({ type: "image", mediaType: (c.source as { media_type?: string } | undefined)?.media_type, ...ref(c as RawImage) });
        break;
    }
  }
  return blocks;
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The bytes behind an image `ref` from toBlocks, read back from the transcript. */
export function readClaudeImage(externalSessionId: string, ref: string, root = projectsDir()): ChatAttachment | undefined {
  const m = /^([A-Za-z0-9-]+)\/(\d+)$/.exec(ref);
  const file = m && findTranscript(externalSessionId, root);
  if (!m || !file) return undefined;
  const needle = `"uuid":"${m[1]}"`;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes(needle)) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.uuid !== m[1]) continue;
    const src = imagesIn((o.message as { content?: unknown } | undefined)?.content)[Number(m[2])]?.source;
    if (src?.type !== "base64" || !src.data || !IMAGE_TYPES.has(src.media_type ?? "")) return undefined;
    return { mediaType: src.media_type as ChatAttachment["mediaType"], data: src.data };
  }
  return undefined;
}

/** Strip Claude Code's internal wrappers from user text (command / caveat tags). */
function cleanUserText(blocks: ChatBlock[]): ChatBlock[] {
  return blocks
    .map((b) => {
      if (b.type !== "text") return b;
      const t = b.text
        .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, "")
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
        .trim();
      return { ...b, text: t };
    })
    .filter((b) => b.type !== "text" || b.text.length > 0);
}

/**
 * A message the user typed while Claude was working: Claude Code records it as a `queued_command` attachment
 * (delivered mid-turn), not as a user message. Subagent hand-backs and task notifications use the same
 * mechanism (origin "peer", commandMode "task-notification", or isMeta) and are not the user's words.
 */
export function asideOf(o: Record<string, unknown>): string | undefined {
  const a = o.type === "attachment" ? (o.attachment as Record<string, unknown> | undefined) : undefined;
  if (a?.type !== "queued_command" || a.commandMode !== "prompt" || a.isMeta === true) return undefined;
  const kind = (a.origin as { kind?: string } | undefined)?.kind;
  if (kind !== undefined && kind !== "human") return undefined;
  const text = typeof a.prompt === "string" ? a.prompt : toBlocks(a.prompt).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  return text.trim() || undefined;
}

export function readClaudeTranscript(externalSessionId: string, root = projectsDir()): ChatMessage[] | undefined {
  const file = findTranscript(externalSessionId, root);
  if (!file) return undefined;
  const out: ChatMessage[] = [];
  for (const o of parseLines(fs.readFileSync(file, "utf8"))) {
    const aside = asideOf(o);
    if (aside) {
      out.push({ id: String(o.uuid ?? `aside-${out.length}`), role: "user", ts: typeof o.timestamp === "string" ? o.timestamp : undefined, blocks: [{ type: "text", text: aside }], aside: true });
      continue;
    }
    if (o.type !== "user" && o.type !== "assistant") continue;
    if (o.isMeta === true) continue;
    const msg = o.message as { role?: string; content?: unknown; id?: string; model?: string } | undefined;
    if (!msg) continue;
    let blocks = toBlocks(msg.content, typeof o.uuid === "string" ? o.uuid : undefined);
    if (o.type === "user") blocks = cleanUserText(blocks);
    if (!blocks.length) continue;
    out.push({
      id: String(o.uuid ?? msg.id ?? out.length),
      role: o.type,
      ts: typeof o.timestamp === "string" ? o.timestamp : undefined,
      blocks,
      sidechain: o.isSidechain === true || undefined,
      model: o.type === "assistant" ? msg.model : undefined,
    });
  }
  // A queued message that was also recorded as a regular user message later is shown once, as that message.
  const typed = new Set(out.filter((m) => m.role === "user" && !m.aside).map((m) => m.blocks.map((b) => (b.type === "text" ? b.text.trim() : "")).join("")));
  return out.filter((m) => !m.aside || !typed.has((m.blocks[0] as { text: string }).text));
}
