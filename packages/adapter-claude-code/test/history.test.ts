import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeProjectDir, listHistorySessions, readClaudeTranscript } from "../src/index.js";

describe("history (transcripts on disk)", () => {
  it("lists sessions with title/cwd and converts messages, skipping meta and internal lines", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-hist-"));
    const dir = path.join(root, encodeProjectDir("/Users/me/app"));
    fs.mkdirSync(dir);
    const lines = [
      { type: "permission-mode", mode: "default" },
      { type: "user", uuid: "u1", sessionId: "s-1", cwd: "/Users/me/app", gitBranch: "main", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "Fix the login bug" } },
      { type: "user", uuid: "m1", isMeta: true, sessionId: "s-1", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "caveat" } },
      { type: "assistant", uuid: "a1", sessionId: "s-1", timestamp: "2026-12-01T10:00:05Z", message: { id: "msg1", model: "claude-opus-5-5", role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/Users/me/app/a.ts", old_string: "a", new_string: "b" } }] } },
      { type: "user", uuid: "u2", sessionId: "s-1", timestamp: "2026-12-01T10:00:06Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
      { type: "ai-title", aiTitle: "Login bug fix", sessionId: "s-1" },
    ];
    fs.writeFileSync(path.join(dir, "s-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "empty.jsonl"), JSON.stringify({ type: "permission-mode" }) + "\n");

    const sessions = listHistorySessions(root);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ agent: "claude-code", externalSessionId: "s-1", cwd: "/Users/me/app", title: "Login bug fix", gitBranch: "main", startedAt: "2026-12-01T10:00:00Z", lastActivityAt: "2026-12-01T10:00:06Z" });

    const msgs = readClaudeTranscript("s-1", root)!;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[1]!.blocks.map((b) => b.type)).toEqual(["thinking", "tool_use"]);
    expect(msgs[2]!.blocks[0]).toEqual({ type: "tool_result", toolUseId: "t1", content: "ok", isError: false });
    expect(readClaudeTranscript("../etc/passwd", root)).toBeUndefined();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

import { parseUsage } from "../src/usage.js";
describe("parseUsage", () => {
  it("reads the newer format with time used between the percent and the reset", () => {
    const u = parseUsage("You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 49% used · 2h 5m of 5h · resets Dec 13 at 12:50am (Asia/Calcutta)\nCurrent week (all models): 15% used · day 5 of 7 · resets Dec 15 at 9:30pm (Asia/Calcutta)\n\nLast 24h · 134 requests · 2 sessions\n  52%  Start fresh when you switch tasks · run /clear");
    expect(u.limits).toEqual([
      { label: "Current session", percent: 49, resets: "Dec 13 at 12:50am (Asia/Calcutta)" },
      { label: "Current week (all models)", percent: 15, resets: "Dec 15 at 9:30pm (Asia/Calcutta)" },
    ]);
  });
  it("reads limit lines and the plan line, keeping the raw text", () => {
    const u = parseUsage("You are currently using your subscription\n\nCurrent session: 86% used · resets Dec 2 at 7:40pm (Asia/Calcutta)\nCurrent week (all models): 11% used · resets Dec 8 at 9:30pm\n\nLast 24h · 360 requests");
    expect(u.plan).toBe("You are currently using your subscription");
    expect(u.limits).toEqual([
      { label: "Current session", percent: 86, resets: "Dec 2 at 7:40pm (Asia/Calcutta)" },
      { label: "Current week (all models)", percent: 11, resets: "Dec 8 at 9:30pm" },
    ]);
    expect(parseUsage("Something else entirely").limits).toEqual([]);
  });
});

describe("messages typed while Claude works", () => {
  it("shows the user's queued messages inline, not subagent hand-backs or notifications", async () => {
    const { asideOf } = await import("../src/history.js");
    const q = (attachment: Record<string, unknown>) => ({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", ...attachment } });
    expect(asideOf(q({ prompt: "also add tests", origin: { kind: "human" } }))).toBe("also add tests");
    expect(asideOf(q({ prompt: "no origin, typed locally" }))).toBe("no origin, typed locally");
    expect(asideOf(q({ prompt: "<agent-message>", origin: { kind: "peer" }, isMeta: true }))).toBeUndefined();
    expect(asideOf(q({ prompt: "<task-notification>", commandMode: "task-notification" }))).toBeUndefined();
    expect(asideOf({ type: "user", message: { content: "hi" } })).toBeUndefined();
  });

  it("never titles a chat with Claude Code's other records (! bash mode, task notices)", async () => {
    const { isCommandRecord } = await import("../src/normalize.js");
    expect(isCommandRecord("<bash-input>git status</bash-input>")).toBe(true);
    expect(isCommandRecord("<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>")).toBe(true);
    expect(isCommandRecord("<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>")).toBe(true);
    expect(isCommandRecord("<some-future-record>x</some-future-record>")).toBe(true);
    expect(isCommandRecord("<div> isn't rendering, can you fix it?")).toBe(false);
    expect(isCommandRecord("Fix the <bash-input> parsing")).toBe(false);
  });

  it("never titles a chat with a slash-command record, and skips chats that are only one (/clear)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-hist-"));
    const dir = path.join(root, encodeProjectDir("/Users/me/app"));
    fs.mkdirSync(dir);
    const cmd = (id: string, name: string) => ({ type: "user", uuid: `c-${id}`, sessionId: id, cwd: "/Users/me/app", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args></command-args>` } });
    const out = (id: string) => ({ type: "user", uuid: `o-${id}`, sessionId: id, timestamp: "2026-12-01T10:00:01Z", message: { role: "user", content: "<local-command-stdout></local-command-stdout>" } });
    const write = (id: string, lines: object[]) => fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    write("cleared", [cmd("cleared", "clear"), out("cleared")]);
    write("model-first", [
      cmd("model-first", "model"),
      out("model-first"),
      { type: "user", uuid: "u1", sessionId: "model-first", timestamp: "2026-12-01T10:00:02Z", message: { role: "user", content: "Add dark mode" } },
      { type: "assistant", uuid: "a1", sessionId: "model-first", timestamp: "2026-12-01T10:00:03Z", message: { id: "m", role: "assistant", content: [{ type: "text", text: "On it" }] } },
    ]);
    const sessions = listHistorySessions(root);
    expect(sessions.map((s) => [s.externalSessionId, s.title])).toEqual([["model-first", "Add dark mode"]]);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

import { readClaudeImage, toBlocks } from "../src/history.js";
describe("transcript images", () => {
  const PNG = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const img = (data = PNG, media_type = "image/png") => ({ type: "image", source: { type: "base64", media_type, data } });

  it("gives attached and tool-returned images a ref and reads their bytes back", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-img-"));
    const dir = path.join(root, encodeProjectDir("/Users/me/app"));
    fs.mkdirSync(dir);
    const lines = [
      { type: "user", uuid: "u-1", sessionId: "s-2", message: { role: "user", content: [img(), { type: "text", text: "look" }] } },
      { type: "user", uuid: "u-2", sessionId: "s-2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "frames" }, img("AAAA"), img("BBBB", "image/jpeg")] }] } },
    ];
    fs.writeFileSync(path.join(dir, "s-2.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

    const msgs = readClaudeTranscript("s-2", root)!;
    expect(msgs[0]!.blocks[0]).toEqual({ type: "image", mediaType: "image/png", ref: "u-1/0" });
    expect(msgs[1]!.blocks[0]).toEqual({ type: "tool_result", toolUseId: "t1", content: "frames", isError: false, images: [{ ref: "u-2/0", mediaType: "image/png" }, { ref: "u-2/1", mediaType: "image/jpeg" }] });
    expect(readClaudeImage("s-2", "u-1/0", root)).toEqual({ mediaType: "image/png", data: PNG });
    expect(readClaudeImage("s-2", "u-2/1", root)).toEqual({ mediaType: "image/jpeg", data: "BBBB" });
    expect(readClaudeImage("s-2", "u-2/2", root)).toBeUndefined();
    expect(readClaudeImage("s-2", "../x/0", root)).toBeUndefined();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("leaves images without a ref when the line has no uuid", () => {
    expect(toBlocks([img()])).toEqual([{ type: "image", mediaType: "image/png" }]);
  });

  it("refuses non-image media types", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-img-"));
    const dir = path.join(root, encodeProjectDir("/x"));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "s-3.jsonl"), JSON.stringify({ type: "user", uuid: "u-9", message: { role: "user", content: [img("PHN2Zz4=", "image/svg+xml")] } }) + "\n");
    expect(readClaudeImage("s-3", "u-9/0", root)).toBeUndefined();
    fs.rmSync(root, { recursive: true, force: true });
  });
});
