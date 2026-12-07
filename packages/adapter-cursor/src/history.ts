/**
 * Cursor's agent chats, read from its transcripts: ~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl,
 * one { role, message: { content: [blocks] } } per line. Read-only: Agenters never writes there.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatBlock, ChatMessage, HistorySession } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { AGENT_ID } from "./normalize.js";

export const cursorProjectsDir = () => path.join(process.env.CURSOR_HOME ?? path.join(os.homedir(), ".cursor"), "projects");

/**
 * Cursor names a project's folder after its path with every non-alphanumeric character as "-"
 * (/Users/me/testing/welcome_cursor → Users-me-testing-welcome-cursor), which can't be reversed exactly.
 * Walk the disk instead, matching each folder's name in the same encoding.
 */
export function resolveProjectDir(encoded: string, root = "/"): string | undefined {
  const enc = (s: string) => s.replace(/[^A-Za-z0-9]/g, "-");
  const walk = (dir: string, rest: string): string | undefined => {
    if (!rest) return dir;
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return undefined;
    }
    // Longest names first, so "welcome-cursor" wins over "welcome" when both exist.
    for (const n of names.sort((a, b) => b.length - a.length)) {
      const e = enc(n);
      if (rest === e) return path.join(dir, n);
      if (rest.startsWith(`${e}-`)) {
        const hit = walk(path.join(dir, n), rest.slice(e.length + 1));
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(root, encoded.replace(/^-+/, ""));
}

interface Line {
  role?: string;
  message?: { content?: unknown };
}

function parse(file: string): Line[] {
  const out: Line[] = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as Line);
    } catch {
      /* a line being written */
    }
  }
  return out;
}

/** Cursor wraps what you typed in <user_query>, after a <timestamp>; show only what you typed. */
function cleanUser(text: string): string {
  const q = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(text);
  return (q ? q[1]! : text.replace(/<timestamp>[\s\S]*?<\/timestamp>/g, "")).trim();
}

function blocks(content: unknown, role: string): ChatBlock[] {
  if (typeof content === "string") return [{ type: "text", text: role === "user" ? cleanUser(content) : content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap((b: Record<string, unknown>): ChatBlock[] => {
    if (b.type === "text" && typeof b.text === "string") return [{ type: "text", text: role === "user" ? cleanUser(b.text) : b.text }];
    if ((b.type === "thinking" || b.type === "reasoning") && typeof (b.thinking ?? b.text) === "string") return [{ type: "thinking", text: String(b.thinking ?? b.text) }];
    if (b.type === "tool_use" && typeof b.name === "string") return [{ type: "tool_use", id: String(b.id ?? ""), name: b.name, input: b.input }];
    if (b.type === "tool_result") return [{ type: "tool_result", toolUseId: String(b.tool_use_id ?? ""), content: typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""), isError: b.is_error === true }];
    return [];
  });
}

function transcripts(root: string): { file: string; id: string; project: string }[] {
  const out: { file: string; id: string; project: string }[] = [];
  let projects: string[] = [];
  try {
    projects = fs.readdirSync(root).filter((p) => !p.startsWith("."));
  } catch {
    return out;
  }
  for (const p of projects) {
    const dir = path.join(root, p, "agent-transcripts");
    let ids: string[] = [];
    try {
      ids = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const id of ids) {
      const file = [path.join(dir, id, `${id}.jsonl`), path.join(dir, id)].find((f) => f.endsWith(".jsonl") && fs.existsSync(f));
      if (file) out.push({ file, id: path.basename(file, ".jsonl"), project: p });
    }
  }
  return out;
}

const dirCache = new Map<string, string | undefined>();

export function listCursorSessions(root = cursorProjectsDir()): HistorySession[] {
  return transcripts(root).flatMap(({ file, id, project }) => {
    try {
      const st = fs.statSync(file);
      const lines = parse(file);
      const first = lines.find((l) => l.role === "user");
      if (!first) return [];
      const text = blocks(first.message?.content, "user").find((b) => b.type === "text");
      if (!dirCache.has(project)) dirCache.set(project, resolveProjectDir(project));
      const cwd = dirCache.get(project);
      return [
        {
          agent: AGENT_ID,
          externalSessionId: id,
          cwd: cwd ? toStoredPath(cwd) : undefined,
          title: text && "text" in text ? text.text.replace(/\s+/g, " ").slice(0, 80) : undefined,
          startedAt: new Date(st.birthtimeMs || st.mtimeMs).toISOString(),
          lastActivityAt: new Date(st.mtimeMs).toISOString(),
          transcriptPath: toStoredPath(file),
        },
      ];
    } catch {
      return [];
    }
  });
}

export function readCursorTranscript(externalSessionId: string, root = cursorProjectsDir()): ChatMessage[] | undefined {
  const t = transcripts(root).find((x) => x.id === externalSessionId);
  if (!t) return undefined;
  return parse(t.file).flatMap((l, i): ChatMessage[] => {
    if (l.role !== "user" && l.role !== "assistant") return [];
    const b = blocks(l.message?.content, l.role);
    return b.length ? [{ id: `${externalSessionId}:${i}`, role: l.role, blocks: b }] : [];
  });
}
