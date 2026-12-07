import { afterEach, describe, expect, it } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStartOptions, type ChatStreamEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: false, timeoutSec: 2 } };
const auth = { authorization: "Bearer t", "content-type": "application/json" };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const MODES = [
  { id: "default", label: "Ask", description: "" },
  { id: "plan", label: "Plan", description: "" },
  { id: "acceptEdits", label: "Accept edits", description: "" },
];

/** A fake agent that reports its mode the way Claude Code does: at start, and after each switch. */
function fakeAdapter() {
  const starts: ChatStartOptions[] = [];
  const calls: string[] = [];
  let emit: (ev: ChatStreamEvent) => void = () => {};
  const run: ChatRun = {
    sessionId: "ext-1",
    pid: undefined,
    send: (t) => void calls.push(`send:${t}`),
    setMode: (m) => (calls.push(`mode:${m}`), queueMicrotask(() => emit({ type: "mode", mode: m }))),
    interrupt() {},
    close() {},
    on(l) {
      emit = l;
      queueMicrotask(() => (l({ type: "started", sessionId: "ext-1", cwd: process.cwd() }), l({ type: "mode", mode: starts.at(-1)?.permissionMode ?? "default" })));
      return () => {};
    },
  };
  const adapter: AgentAdapter = { id: "fake", displayName: "Fake", chat: { modes: MODES, available: () => ({ ok: true, command: "fake" }), start: (o) => (starts.push(o), run) } };
  return { adapter, starts, calls, endTurn: () => emit({ type: "turn_end", ok: true }) };
}

let daemon: Daemon;
afterEach(() => daemon.close());

describe("chat modes", () => {
  it("starts in a chosen mode, switches mid-chat, and only accepts modes the agent offers", async () => {
    const fake = fakeAdapter();
    daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: auth, body: JSON.stringify(body) });

    const { agents } = await (await fetch(`${base}/api/agents`, { headers: auth })).json();
    expect(agents[0].modes.map((m: { id: string }) => m.id)).toEqual(["default", "plan", "acceptEdits"]);

    // A mode the agent doesn't offer never reaches its command line.
    expect((await post("/api/chat", { agent: "fake", cwd: process.cwd(), text: "hi", mode: "bypassPermissions" })).status).toBe(200);
    expect(fake.starts[0]!.permissionMode).toBeUndefined();
    daemon.close();

    daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
    const base2 = `http://127.0.0.1:${await daemon.listen(0)}`;
    const post2 = (p: string, body: unknown) => fetch(base2 + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
    const mode2 = async () => (await (await fetch(`${base2}/api/sessions/fake:ext-1`, { headers: auth })).json()).session.chat?.mode;

    // Start in plan mode; the chat reports it.
    expect((await post2("/api/chat", { agent: "fake", cwd: process.cwd(), text: "plan it", mode: "plan" })).status).toBe(200);
    await tick();
    expect(fake.starts[1]!.permissionMode).toBe("plan");
    expect(await mode2()).toBe("plan");

    // Switch while running.
    expect(await (await post2("/api/chat/mode", { sessionId: "fake:ext-1", mode: "acceptEdits" })).json()).toEqual({ applied: true });
    await tick();
    expect(await mode2()).toBe("acceptEdits");
    expect((await post2("/api/chat/mode", { sessionId: "fake:ext-1", mode: "bypassPermissions" })).status).toBe(400);

    // A message carrying a different mode switches before it is sent; the same mode doesn't.
    fake.calls.length = 0;
    fake.endTurn();
    await post2("/api/chat", { sessionId: "fake:ext-1", text: "go", mode: "acceptEdits" });
    fake.endTurn();
    await post2("/api/chat", { sessionId: "fake:ext-1", text: "now plan", mode: "plan" });
    expect(fake.calls).toEqual(["send:go", "mode:plan", "send:now plan"]);
  });
});
