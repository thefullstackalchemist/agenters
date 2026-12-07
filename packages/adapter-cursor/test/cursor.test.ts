import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_HOOK_SCRIPT } from "@agenters/core";
import { cursorHooks, listCursorSessions, normalizeCursorEvent, readCursorTranscript, resolveProjectDir } from "../src/index.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cursor-")));

describe("Cursor history", () => {
  it("finds the project folder behind Cursor's encoded name, and reads what you typed", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "work", "welcome_cursor"), { recursive: true });
    fs.mkdirSync(path.join(root, "work", "welcome"), { recursive: true }); // a shorter look-alike
    const encoded = `${root}/work/welcome_cursor`.replace(/[^A-Za-z0-9]/g, "-");
    expect(resolveProjectDir(encoded)).toBe(path.join(root, "work", "welcome_cursor"));
    expect(resolveProjectDir(`${encoded}-missing`)).toBeUndefined();

    const projects = path.join(root, "projects");
    const dir = path.join(projects, encoded, "agent-transcripts", "c1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "c1.jsonl"),
      [
        { role: "user", message: { content: [{ type: "text", text: "<timestamp>Friday</timestamp>\n<user_query>\nmake a welcome page\n</user_query>" }] } },
        { role: "assistant", message: { content: [{ type: "text", text: "Done." }, { type: "tool_use", id: "t1", name: "Write", input: { path: "index.html" } }] } },
      ]
        .map((l) => JSON.stringify(l))
        .join("\n") + "\n{\"role\":\"assist", // a line still being written
    );
    expect(listCursorSessions(projects)).toEqual([expect.objectContaining({ agent: "cursor", externalSessionId: "c1", cwd: path.join(root, "work", "welcome_cursor"), title: "make a welcome page" })]);
    expect(readCursorTranscript("c1", projects)).toEqual([
      expect.objectContaining({ role: "user", blocks: [{ type: "text", text: "make a welcome page" }] }),
      expect.objectContaining({ role: "assistant", blocks: [{ type: "text", text: "Done." }, { type: "tool_use", id: "t1", name: "Write", input: { path: "index.html" } }] }),
    ]);
  });
});

describe("Cursor events", () => {
  it("reads the Cursor app's hooks and the CLI's Claude-format hooks as Cursor", () => {
    const app = normalizeCursorEvent({ hook_event_name: "afterFileEdit", conversation_id: "c1", workspace_roots: ["/w"], file_path: "/w/a.ts" });
    expect(app).toMatchObject({ agent: "cursor", sessionId: "cursor:c1", type: "file.edit", summary: "Edit /w/a.ts", cwd: "/w", session: { status: "running" } });
    expect(normalizeCursorEvent({ hook_event_name: "stop", conversation_id: "c1", status: "completed" })).toMatchObject({ type: "stop", session: { status: "idle" } });
    // The Cursor app through Claude's hooks: its own event names, with session_id and cwd.
    expect(normalizeCursorEvent({ hook_event_name: "beforeSubmitPrompt", session_id: "c2", cwd: "/w", prompt: "make a page" })).toMatchObject({ sessionId: "cursor:c2", type: "prompt", summary: "make a page", cwd: "/w" });
    expect(normalizeCursorEvent({ hook_event_name: "postToolUse", session_id: "c2", tool_name: "Write", tool_input: { file_path: "/w/index.html" } })).toMatchObject({ type: "file.edit", summary: "Write /w/index.html" });
    const cli = normalizeCursorEvent({ hook_event_name: "PostToolUse", session_id: "g1", cwd: "/w", tool_name: "Bash", tool_input: { command: "npm test" } });
    expect(cli).toMatchObject({ agent: "cursor", sessionId: "cursor:g1", type: "tool.call", summary: "Bash: npm test" });
  });
});

describe("Cursor hooks", () => {
  it("share Agenters' one entry in Claude Code's settings, which Cursor runs (no second entry to double events)", () => {
    const dir = tmp();
    expect(cursorHooks.isInstalled(dir)).toBe(false);
    const r = cursorHooks.installHooks({ configDir: dir, hookScriptPath: "/x/agenters-hook.cjs" });
    expect(r.settingsPath).toBe(path.join(dir, "settings.json"));
    expect(cursorHooks.isInstalled(dir)).toBe(true);
    expect(fs.existsSync(path.join(dir, "hooks.json"))).toBe(false);
  });

  it("the hook script reports Cursor's app and CLI (which run Claude's hooks) as Cursor", async () => {
    const home = tmp();
    const agents: string[] = [];
    const server = http.createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => (agents.push(JSON.parse(b).agent), res.end("{}")));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: (server.address() as { port: number }).port, token: "t" }));
    const fire = (env: Record<string, string>, payload: object = { hook_event_name: "Stop", session_id: "s" }) =>
      new Promise<void>((resolve) => {
        const { GROK_SESSION_ID: _g, ...base } = process.env;
        const p = spawn(process.execPath, [BUNDLED_HOOK_SCRIPT, "claude-code"], { env: { ...base, AGENTERS_HOME: home, ...env } });
        p.on("close", () => resolve());
        p.stdin.end(JSON.stringify(payload));
      });
    await fire({});
    await fire({ GROK_SESSION_ID: "g1" });
    await fire({}, { hook_event_name: "beforeSubmitPrompt", session_id: "c1", cursor_version: "3.2" });
    server.close();
    expect(agents).toEqual(["claude-code", "cursor", "cursor"]);
  });
});
