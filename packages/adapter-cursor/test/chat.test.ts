import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@agenters/core";
import { cursorChat, findGrok } from "../src/index.js";

const fixtures = path.join(import.meta.dirname, "fixtures");
const oldPath = process.env.PATH;
afterEach(() => void (process.env.PATH = oldPath));

function collect(run: ReturnType<typeof cursorChat.start>) {
  const events: ChatStreamEvent[] = [];
  run.on((e) => {
    events.push(e);
    if (e.type === "permission") run.answerPermission!(e.requestId, e.summary.includes("hello") ? "allow" : "deny");
  });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 250 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
    if (!ok()) throw new Error(`timed out; got ${JSON.stringify(events.map((e) => e.type))}`);
  };
  return { events, until, turns: () => events.filter((e) => e.type === "turn_end").length };
}

describe("Cursor chat over ACP", () => {
  it("streams a reply, asks permission for tools, switches modes, and continues a session", async () => {
    process.env.PATH = `${fixtures}${path.delimiter}${oldPath}`;
    expect(findGrok()).toBe(path.join(fixtures, "grok"));
    expect(cursorChat.available()).toEqual({ ok: true, command: path.join(fixtures, "grok") });

    const run = cursorChat.start({ cwd: process.cwd(), prompt: "make hello.txt", permissionMode: "ask" });
    const c = collect(run);
    await c.until(() => c.turns() === 1);
    expect(run.sessionId).toBe("s-new");
    const types = c.events.map((e) => e.type);
    expect(types[0]).toBe("started");
    expect(c.events).toContainEqual({ type: "mode", mode: "ask" }); // the mode asked for at start
    // Streamed text, then one message with the thinking and the text, then the tool call, its permission and result.
    expect(c.events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text)).toEqual(["You said: make hello.txt.", " Writing it.", "Done (ask)."]);
    const messages = c.events.flatMap((e) => (e.type === "message" ? [e.message] : []));
    expect(messages.map((m) => m.blocks)).toEqual([
      [{ type: "thinking", text: "pondering" }, { type: "text", text: "You said: make hello.txt. Writing it." }],
      [{ type: "tool_use", id: "t1", name: "Write hello.txt", input: { path: "hello.txt" } }],
      [{ type: "tool_result", toolUseId: "t1", content: "wrote 5 bytes", isError: false }],
      [{ type: "text", text: "Done (ask)." }],
    ]);
    expect(c.events.find((e) => e.type === "permission")).toMatchObject({ tool: "Write hello.txt", input: { path: "hello.txt" } });
    expect(c.events.find((e) => e.type === "turn_end")).toMatchObject({ ok: true });

    // Mode changes mid-chat, and a refused one comes back as an error.
    run.setMode!("plan");
    await c.until(() => c.events.some((e) => e.type === "mode" && e.mode === "plan"));
    run.setMode!("nope");
    await c.until(() => c.events.some((e) => e.type === "mode" && !!e.error));
    run.close();

    // Continuing a chat: the replayed history isn't shown twice.
    const again = cursorChat.start({ cwd: process.cwd(), resumeSessionId: "s-old", prompt: "again" });
    const c2 = collect(again);
    await c2.until(() => c2.turns() === 1);
    expect(again.sessionId).toBe("s-old");
    expect(JSON.stringify(c2.events)).not.toContain("old reply");
    again.close();
  });

  it("says how to install it when the CLI is missing", () => {
    process.env.PATH = "/nonexistent";
    const home = process.env.HOME;
    process.env.HOME = "/nonexistent";
    try {
      expect(cursorChat.available()).toMatchObject({ ok: false, reason: expect.stringMatching(/install\.sh/) });
    } finally {
      process.env.HOME = home;
    }
  });
});
