import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@agenters/core";
import { codexChat, codexHooks, codexUsage, findCodex, listCodexSessions, normalizeCodexEvent, parseCodexUsage, patchFiles, readCodexTranscript } from "../src/index.js";

const fixtures = path.join(import.meta.dirname, "fixtures");
const home = path.join(fixtures, "home");
const oldPath = process.env.PATH;
afterEach(() => void (process.env.PATH = oldPath));

describe("Codex hooks", () => {
  it("installs into hooks.json next to the user's own hooks, idempotently, and removes only its own", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-hooks-"));
    const file = path.join(dir, "hooks.json");
    const mine = { type: "command", command: "python3 notes.py" };
    fs.writeFileSync(file, JSON.stringify({ description: "mine", hooks: { Stop: [{ hooks: [mine] }] } }));
    const r = codexHooks.installHooks({ hookScriptPath: "/x/agenters-hook.cjs", configDir: dir });
    expect(r.changed).toBe(true);
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(j.description).toBe("mine");
    expect(j.hooks.Stop[0].hooks[0]).toEqual(mine);
    expect(j.hooks.Stop[1].hooks[0].command).toContain("codex");
    expect(j.hooks.PermissionRequest[0].hooks[0].async).toBeUndefined(); // waits for Approve / Deny
    expect(j.hooks.PostToolUse[0].hooks[0].async).toBe(true);
    expect(codexHooks.isInstalled(dir)).toBe(true);
    expect(codexHooks.installHooks({ hookScriptPath: "/x/agenters-hook.cjs", configDir: dir }).changed).toBe(false);
    codexHooks.uninstall({ configDir: dir });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ description: "mine", hooks: { Stop: [{ hooks: [mine] }] } });
    expect(codexHooks.isInstalled(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true });
  });

  it("normalizes Codex's events: apply_patch as an edit of its file, Interrupt as the end of a turn", () => {
    const patch = "*** Begin Patch\n*** Add File: /w/a.html\n+hi\n*** Update File: /w/b.css\n*** End Patch";
    expect(patchFiles(patch)).toEqual(["/w/a.html", "/w/b.css"]);
    const edit = normalizeCodexEvent({ hook_event_name: "PostToolUse", session_id: "t1", cwd: "/w", tool_name: "apply_patch", tool_input: { command: patch }, tool_response: "ok" });
    expect(edit.agent).toBe("codex");
    expect(edit.externalSessionId).toBe("t1");
    expect(edit.type).toBe("file.edit");
    expect(JSON.stringify(edit)).toContain("/w/a.html");
    const stop = normalizeCodexEvent({ hook_event_name: "Interrupt", session_id: "t1", turn_id: "u1" });
    expect(stop.type).toBe(normalizeCodexEvent({ hook_event_name: "Stop", session_id: "t1" }).type);
    expect(codexHooks.approvalOutput!(normalizeCodexEvent({ hook_event_name: "PermissionRequest", session_id: "t1", tool_name: "Bash", tool_input: { command: "ls" } }), "deny", "no")).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "no" } },
    });
  });
});

describe("Codex history", () => {
  it("lists chats with Codex's name for them, skipping empty chats and subagents' threads", () => {
    const s = listCodexSessions(home);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ agent: "codex", externalSessionId: "11111111-2222-3333-4444-555555555555", cwd: "/work/site", title: "Welcome page", startedAt: "2026-12-05T07:20:29.599Z" });
  });

  it("reads a transcript: what you typed, reasoning, commands, file changes and the reply", () => {
    const t = readCodexTranscript("11111111-2222-3333-4444-555555555555", home)!;
    const flat = t.map((m) => `${m.role}:${m.blocks.map((b) => (b.type === "text" || b.type === "thinking" ? `${b.type}=${b.text}` : b.type === "tool_use" ? `use=${b.name}:${JSON.stringify(b.input)}` : b.type === "tool_result" ? `result=${b.content}${b.isError ? "!" : ""}` : b.type)).join()}`);
    expect(flat).toEqual([
      "user:text=make a   welcome page",
      "assistant:thinking=Looking around",
      'assistant:use=Bash:{"command":"ls"}',
      "user:result=nope!",
      'assistant:use=Edit:{"file_path":"/work/site/index.html","files":["/work/site/index.html"]}',
      "user:result=Success.",
      "assistant:text=Created index.html",
    ]);
    expect(readCodexTranscript("nope", home)).toBeUndefined();
  });
});

describe("Codex app-server", () => {
  const useFake = () => {
    process.env.PATH = `${fixtures}${path.delimiter}${oldPath}`;
    expect(findCodex()).toBe(path.join(fixtures, "codex"));
  };

  it("reads plan usage", async () => {
    useFake();
    const u = await codexUsage.fetch(5000);
    expect(u.plan).toBe("Plus");
    expect(u.limits.map((l) => [l.label, l.percent])).toEqual([["5-hour limit", 12.6], ["Weekly limit", 40]]);
    expect(() => parseCodexUsage({ rateLimits: null })).toThrow();
  });

  it("chats: streams the reply, asks before running a command, applies modes per turn, interrupts, resumes", async () => {
    useFake();
    const run = codexChat.start({ cwd: process.cwd(), prompt: "run it", permissionMode: "read-only" });
    const events: ChatStreamEvent[] = [];
    run.on((e) => {
      events.push(e);
      if (e.type === "permission") run.answerPermission!(e.requestId, "allow");
    });
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 250 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
      if (!ok()) throw new Error(`timed out; got ${JSON.stringify(events.map((e) => e.type))}`);
    };
    const turns = () => events.filter((e) => e.type === "turn_end").length;
    await until(() => turns() === 1);
    expect(events.find((e) => e.type === "started")).toMatchObject({ sessionId: "thr_new", model: "gpt-fake" });
    expect(events.find((e) => e.type === "permission")).toMatchObject({ tool: "Bash", summary: "touch hello.txt" });
    const blocks = events.flatMap((e) => (e.type === "message" ? e.message.blocks : []));
    expect(blocks.find((b) => b.type === "tool_use")).toMatchObject({ name: "Bash", id: "cmd1" });
    expect(blocks.find((b) => b.type === "tool_result")).toMatchObject({ toolUseId: "cmd1", content: "done", isError: false });
    expect(events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello");
    const reply = blocks.filter((b) => b.type === "text").pop() as { text: string };
    expect(reply.text).toContain('["start","read-only","on-request"]');
    expect(reply.text).toContain('["turn","readOnly","on-request"]');
    expect(events.find((e) => e.type === "turn_end")).toMatchObject({ ok: true });

    run.setMode!("full-access");
    run.send("again");
    await until(() => turns() === 2);
    expect((events.filter((e) => e.type === "message").pop() as { message: { blocks: { text: string }[] } }).message.blocks[0]!.text).toContain('["turn","dangerFullAccess","never"]');

    run.send("wait for it");
    await new Promise((r) => setTimeout(r, 150));
    run.interrupt();
    await until(() => turns() === 3);
    expect(events.filter((e) => e.type === "turn_end").pop()).toMatchObject({ ok: true });
    run.close();

    const again = codexChat.start({ cwd: process.cwd(), resumeSessionId: "thr_old", prompt: "hi" });
    const ev2: ChatStreamEvent[] = [];
    again.on((e) => ev2.push(e));
    for (let i = 0; i < 250 && !ev2.some((e) => e.type === "turn_end"); i++) await new Promise((r) => setTimeout(r, 20));
    expect(ev2.find((e) => e.type === "started")).toMatchObject({ sessionId: "thr_old" });
    expect(JSON.stringify(ev2)).toContain('[\\"resume\\",true]');
    again.close();
  });
});
