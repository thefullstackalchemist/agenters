import { afterEach, describe, expect, it } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStreamEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: true, timeoutSec: 2 } };
const auth = { authorization: "Bearer t", "content-type": "application/json" };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A fake agent: records what it's sent and interrupts; the test ends turns and the process. */
function fakeAdapter() {
  const sent: string[] = [];
  let interrupts = 0;
  let emit: (ev: ChatStreamEvent) => void = () => {};
  const run: ChatRun = {
    sessionId: "ext-1",
    pid: undefined,
    send: (t) => void sent.push(t),
    interrupt: () => void interrupts++,
    close() {},
    on(l) {
      emit = l;
      queueMicrotask(() => l({ type: "started", sessionId: "ext-1", cwd: process.cwd() }));
      return () => {};
    },
  };
  const adapter: AgentAdapter = { id: "fake", displayName: "Fake", chat: { available: () => ({ ok: true, command: "fake" }), start: (o) => (o.prompt && sent.push(o.prompt), run) } };
  return { adapter, sent, interrupts: () => interrupts, emit: (ev: ChatStreamEvent) => emit(ev), endTurn: () => emit({ type: "turn_end", ok: true }), exit: () => emit({ type: "exit", code: 0 }) };
}

let daemon: Daemon;
afterEach(() => daemon.close());

async function setup() {
  const fake = fakeAdapter();
  const events: { type: string; queue?: { id: string; text: string }[]; dropped?: string[]; queuedId?: string }[] = [];
  daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
  const base = `http://127.0.0.1:${await daemon.listen(0)}`;
  const post = (path: string, body?: unknown, method = "POST") => fetch(`${base}${path}`, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  await post("/api/chat", { agent: "fake", cwd: process.cwd(), text: "first" });
  await tick();
  const id = "fake:ext-1";
  const queue = async () => ((await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`, { headers: auth })).json()).session.chat?.queue ?? []) as { id: string; text: string }[];
  return { fake, base, post, id, queue, events };
}

describe("messages sent while the agent works", () => {
  it("queues behind work the agent took up on its own after its turn ended (a background task finishing)", async () => {
    const { fake, post, id, queue } = await setup();
    fake.endTurn();
    await tick();
    // No message from you, but the agent starts working again.
    fake.emit({ type: "delta", messageId: "m2", text: "The build finished, checking…" });
    await tick();
    await post("/api/chat", { sessionId: id, text: "/compact" });
    expect(fake.sent).toEqual(["first"]);
    expect((await queue()).map((q) => q.text)).toEqual(["/compact"]);
    fake.endTurn();
    await tick();
    expect(fake.sent).toEqual(["first", "/compact"]);
  });

  it("waits in a queue and goes out one per turn, in order", async () => {
    const { fake, post, id, queue } = await setup();
    await post("/api/chat", { sessionId: id, text: "second" });
    await post("/api/chat", { sessionId: id, text: "third" });
    expect(fake.sent).toEqual(["first"]);
    expect((await queue()).map((q) => q.text)).toEqual(["second", "third"]);

    fake.endTurn();
    await tick();
    expect(fake.sent).toEqual(["first", "second"]);
    expect((await queue()).map((q) => q.text)).toEqual(["third"]);
    fake.endTurn();
    await tick();
    expect(fake.sent).toEqual(["first", "second", "third"]);
    expect(await queue()).toEqual([]);
    fake.endTurn();
    await tick();
    await post("/api/chat", { sessionId: id, text: "idle now" });
    expect(fake.sent.at(-1)).toBe("idle now"); // not busy: straight through
  });

  it("can drop a queued message, or send one now by stopping the turn", async () => {
    const { fake, post, id, queue } = await setup();
    await post("/api/chat", { sessionId: id, text: "a" });
    await post("/api/chat", { sessionId: id, text: "b" });
    const [a, b] = await queue();
    expect((await post(`/api/chat/${encodeURIComponent(id)}/queue/${a!.id}`, undefined, "DELETE")).ok).toBe(true);
    expect((await queue()).map((q) => q.text)).toEqual(["b"]);
    expect((await post(`/api/chat/${encodeURIComponent(id)}/queue/${b!.id}/now`)).ok).toBe(true);
    expect(fake.interrupts()).toBe(1);
    fake.endTurn(); // the interrupted turn ends
    await tick();
    expect(fake.sent).toEqual(["first", "b"]);
  });

  it("hands queued messages back if the agent exits", async () => {
    const { fake, post, id, queue } = await setup();
    await post("/api/chat", { sessionId: id, text: "lost?" });
    expect(await queue()).toHaveLength(1);
    fake.exit();
    await tick();
    expect(fake.sent).toEqual(["first"]);
    expect(await queue()).toEqual([]);
  });
});
