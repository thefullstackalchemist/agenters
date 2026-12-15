import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Store, REDACTED } from "@agenters/core";
import { claudeHooks as a } from "../src/index.js";
const base = { session_id: "s1", transcript_path: "/t/s1.jsonl", cwd: "/repo" };
const at = (sec: number) => new Date(Date.UTC(2026, 11, 2, 10, 0, sec)).toISOString();

describe("Store", () => {
  it("creates sessions, never overwrites names, logs renames, and redacts payloads", () => {
    const store = new Store(":memory:");
    store.ingest(a.normalize({ ...base, hook_event_name: "SessionStart", source: "startup" }, at(0)), { gitBranch: "main" });
    store.ingest(a.normalize({ ...base, hook_event_name: "UserPromptSubmit", prompt: "first prompt" }, at(1)));
    store.ingest(a.normalize({ ...base, hook_event_name: "UserPromptSubmit", prompt: "second prompt" }, at(2)));
    expect(store.getSession("claude-code:s1")).toMatchObject({ name: "first prompt", git_branch: "main", status: "running" });

    store.renameSession("claude-code:s1", "Auth refactor");
    store.ingest(a.normalize({ ...base, hook_event_name: "UserPromptSubmit", prompt: "third", session_title: "Auto title" }, at(3)));
    expect(store.getSession("claude-code:s1")!.name).toBe("Auth refactor");
    expect(store.listEvents("claude-code:s1").some((e) => e.type === "session.renamed")).toBe(true);

    store.ingest(a.normalize({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789" } }, at(4)));
    const last = store.listEvents("claude-code:s1").find((e) => e.type === "tool.call")!;
    expect(last.payload_json).not.toContain("ghp_abc");
    expect(last.summary).toContain(REDACTED);
  });

  it("a cleared session gets a new row linked by forked_from", () => {
    const store = new Store(":memory:");
    store.ingest(a.normalize({ ...base, hook_event_name: "SessionStart", source: "startup" }, at(0)));
    store.ingest(a.normalize({ ...base, hook_event_name: "SessionEnd", reason: "clear" }, at(5)));
    store.ingest(a.normalize({ ...base, session_id: "s2", hook_event_name: "SessionStart", source: "clear" }, at(6)));
    expect(store.getSession("claude-code:s1")!.status).toBe("ended");
    expect(store.getSession("claude-code:s2")).toMatchObject({ forked_from: "claude-code:s1", status: "idle" });
  });

  it("late async events don't revive an ended session", () => {
    const store = new Store(":memory:");
    // The end arrives first; its transcript is on disk, so it's a real chat.
    const transcript = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agenters-t-")), "s1.jsonl");
    fs.writeFileSync(transcript, "{}\n");
    store.ingest(a.normalize({ ...base, transcript_path: transcript, hook_event_name: "SessionEnd", reason: "other" }, at(5)));
    store.ingest(a.normalize({ ...base, transcript_path: transcript, hook_event_name: "Stop" }, at(4)));
    expect(store.getSession("claude-code:s1")).toMatchObject({ status: "ended", last_seen: at(5) });
  });

  it("links subagents to their parent and searches across sessions", () => {
    const store = new Store(":memory:");
    store.ingest(a.normalize({ ...base, hook_event_name: "SubagentStart", agent_id: "ag1", agent_type: "Explore" }, at(1)));
    store.ingest(a.normalize({ ...base, hook_event_name: "PostToolUse", agent_id: "ag1", agent_type: "Explore", tool_name: "Grep", tool_input: { pattern: "needleInHaystack" } }, at(2)));
    store.ingest(a.normalize({ ...base, hook_event_name: "SubagentStop", agent_id: "ag1", agent_type: "Explore" }, at(3)));
    const child = store.getSession("claude-code:s1/agent:ag1")!;
    expect(child).toMatchObject({ kind: "subagent", parent_session_id: "claude-code:s1", status: "ended", name: "Explore" });
    expect(store.listSessions().map((s) => s.id)).toEqual(["claude-code:s1"]);
    expect(store.listSessions()[0]!.subagent_count).toBe(1);
    expect(store.listEvents("claude-code:s1", { includeSubagents: true })).toHaveLength(3);
    const hits = store.search("needleInHaystack");
    expect(hits.map((h) => h.session.id)).toEqual(["claude-code:s1/agent:ag1"]);
  });

  it("never names a chat after a slash command, live or imported, and cleans old names once", () => {
    const store = new Store(":memory:");
    store.ingest(a.normalize({ ...base, hook_event_name: "UserPromptSubmit", prompt: "/clear" }, at(0)));
    store.ingest(a.normalize({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Fix the build" }, at(1)));
    expect(store.getSession("claude-code:s1")!.name).toBe("Fix the build");

    // Rows saved before this fix: an empty /clear import, one with a live event, one from hooks.
    const markup = "<command-name>/clear</command-name> <command-message>clear</command-message>";
    store.upsertHistorySession({ id: "claude-code:old", agent: "claude-code", externalId: "old", title: markup, startedAt: at(2), lastSeen: at(2) });
    store.upsertHistorySession({ id: "claude-code:kept", agent: "claude-code", externalId: "kept", title: markup, startedAt: at(2), lastSeen: at(2) });
    store.ingest(a.normalize({ ...base, session_id: "kept", hook_event_name: "Stop" }, at(3)));
    store.db.prepare("UPDATE sessions SET name = ? WHERE id = 'claude-code:s1'").run(markup);
    store.upsertHistorySession({ id: "claude-code:bang", agent: "claude-code", externalId: "bang", title: "<bash-input>git status</bash-input>", startedAt: at(2), lastSeen: at(2) });
    store.db.pragma("user_version = 4");
    (store as unknown as { migrate(): void }).migrate();
    expect(store.getSession("claude-code:old")).toBeUndefined();
    expect(store.getSession("claude-code:bang")).toBeUndefined();
    expect(store.isDeleted("claude-code:old")).toBe(false);
    expect(store.getSession("claude-code:kept")!.name).toBeNull();
    expect(store.getSession("claude-code:s1")!.name).toBeNull();
  });

  it("doesn't make a chat from a lone session end (claude mcp list, claude doctor)", () => {
    const store = new Store(":memory:");
    expect(store.ingest(a.normalize({ ...base, session_id: "cli", hook_event_name: "SessionEnd", reason: "other" }, at(0)))).toBeUndefined();
    expect(store.getSession("claude-code:cli")).toBeUndefined();
    store.ingest(a.normalize({ ...base, session_id: "real", hook_event_name: "SessionStart", source: "startup" }, at(1)));
    store.ingest(a.normalize({ ...base, session_id: "real", hook_event_name: "SessionEnd", reason: "exit" }, at(2)));
    expect(store.getSession("claude-code:real")!.status).toBe("ended");
  });

  it("names projects by folder, and an empty name goes back to the folder's", () => {
    const store = new Store(":memory:");
    store.setProjectName("/repo", "  Shop   front ");
    expect(store.projectNames().get("/repo")).toBe("Shop front");
    store.setProjectName("/repo", "Storefront");
    expect([...store.projectNames()]).toEqual([["/repo", "Storefront"]]);
    store.setProjectName("/repo", "  ");
    expect(store.projectNames().size).toBe(0);
  });

  it("drops a terminal chat that ends with nothing in it, keeps one with a prompt", () => {
    const store = new Store(":memory:");
    store.ingest(a.normalize({ ...base, session_id: "quit", hook_event_name: "SessionStart", source: "startup" }, at(0)));
    store.ingest(a.normalize({ ...base, session_id: "quit", hook_event_name: "SessionEnd", reason: "exit" }, at(1)));
    expect(store.dropIfEmpty("claude-code:quit")).toBe(true);
    expect(store.getSession("claude-code:quit")).toBeUndefined();
    expect(store.isDeleted("claude-code:quit")).toBe(false);

    store.ingest(a.normalize({ ...base, session_id: "used", hook_event_name: "SessionStart", source: "startup" }, at(2)));
    store.ingest(a.normalize({ ...base, session_id: "used", hook_event_name: "UserPromptSubmit", prompt: "/Users/me/app/x.ts crashes on load" }, at(3)));
    expect(store.dropIfEmpty("claude-code:used")).toBe(false);

    // Opened, then /resume'd into another chat: a command prompt, no reply, no end.
    store.ingest(a.normalize({ ...base, session_id: "resumed", hook_event_name: "SessionStart", source: "startup" }, at(4)));
    store.ingest(a.normalize({ ...base, session_id: "resumed", hook_event_name: "UserPromptSubmit", prompt: "/resume" }, at(5)));
    expect(store.getSession("claude-code:resumed")!.status).toBe("running");
    expect(store.quietEmptyChats(at(4)).map((s) => s.id)).toEqual([]);
    expect(store.quietEmptyChats(at(60)).map((s) => s.id)).toEqual(["claude-code:resumed"]);
    expect(store.dropIfEmpty("claude-code:resumed")).toBe(true);
    // An absolute path isn't a slash command: the chat is named after it.
    expect(store.getSession("claude-code:used")!.name).toBe("/Users/me/app/x.ts crashes on load");
  });

  it("name clean-ups keep a kept chat's access and checkpoints", () => {
    const store = new Store(":memory:");
    const markup = "<command-name>/model</command-name>";
    store.upsertHistorySession({ id: "claude-code:kept", agent: "claude-code", externalId: "kept", title: markup, startedAt: at(0), lastSeen: at(0) });
    store.ingest(a.normalize({ ...base, session_id: "kept", hook_event_name: "Stop" }, at(1)));
    store.addCheckpoint("claude-code:kept", { at: at(1), root: "/repo", tree: "abc" });
    store.db.pragma("user_version = 4");
    (store as unknown as { migrate(): void }).migrate();
    expect(store.getSession("claude-code:kept")!.name).toBeNull();
    expect(store.checkpoints("claude-code:kept")).toHaveLength(1);
  });
});
