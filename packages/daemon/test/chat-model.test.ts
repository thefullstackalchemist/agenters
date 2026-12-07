import { afterEach, describe, expect, it } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStartOptions, type ChatStreamEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: true, timeoutSec: 2 } };
const auth = { authorization: "Bearer t", "content-type": "application/json" };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A fake agent whose runs switch model in place only when `inPlace` says so (Claude: not for a new effort). */
function fakeAdapter(inPlace: (model?: string, effort?: string) => boolean) {
  const starts: ChatStartOptions[] = [];
  const log: string[] = [];
  const emits: ((ev: ChatStreamEvent) => void)[] = [];
  const adapter: AgentAdapter = {
    id: "fake",
    displayName: "Fake",
    chat: {
      available: () => ({ ok: true, command: "fake" }),
      models: async () => [{ id: "default", label: "Default" }, { id: "big", label: "Big", efforts: ["low", "high"] }],
      start(o) {
        starts.push(o);
        let emit: (ev: ChatStreamEvent) => void = () => {};
        const run: ChatRun = {
          sessionId: "ext-1",
          pid: undefined,
          send: (t) => void log.push(`send:${t}`),
          setModel: (m, e) => (inPlace(m, e) ? (log.push(`model:${m}/${e ?? "-"}`), true) : false),
          compact: () => void log.push("compact"),
          interrupt() {},
          close: () => void log.push("close"),
          on(l) {
            emit = l;
            emits.push((ev) => emit(ev));
            queueMicrotask(() => l({ type: "started", sessionId: "ext-1", cwd: process.cwd() }));
            return () => (emit = () => {});
          },
        };
        return run;
      },
    },
  };
  return { adapter, starts, log, emit: (ev: ChatStreamEvent) => emits.at(-1)!(ev), emitOld: (ev: ChatStreamEvent) => emits[0]!(ev) };
}

let daemon: Daemon;
afterEach(() => daemon.close());

async function setup(inPlace: (model?: string, effort?: string) => boolean) {
  const fake = fakeAdapter(inPlace);
  daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
  const base = `http://127.0.0.1:${await daemon.listen(0)}`;
  const post = (p: string, body?: unknown) => fetch(base + p, { method: "POST", headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
  const chat = async () => (await (await fetch(`${base}/api/sessions/fake:ext-1`, { headers: auth })).json()).session.chat;
  await post("/api/chat", { agent: "fake", cwd: process.cwd(), text: "hi", model: "big", effort: "low" });
  await tick();
  return { fake, base, post, chat };
}

describe("chat model, usage and compact", () => {
  it("starts with the chosen model and effort, and lists the agent's models", async () => {
    const { fake, base } = await setup(() => true);
    expect(fake.starts[0]).toMatchObject({ model: "big", effort: "low" });
    expect((await (await fetch(`${base}/api/agents/fake/models`, { headers: auth })).json()).models.map((m: { id: string }) => m.id)).toEqual(["default", "big"]);
  });

  it("switches in place when the agent can, else restarts on the same conversation", async () => {
    const { fake, post, chat } = await setup((_m, e) => e === "low"); // like Claude: effort is fixed per process
    fake.emit({ type: "turn_end", ok: true });
    await post("/api/chat", { sessionId: "fake:ext-1", text: "two", model: "default", effort: "low" });
    expect(fake.log).toContain("model:default/low");
    expect(fake.starts).toHaveLength(1);
    fake.emit({ type: "turn_end", ok: true });

    await post("/api/chat", { sessionId: "fake:ext-1", text: "three", model: "big", effort: "high" });
    await tick();
    expect(fake.starts).toHaveLength(2);
    expect(fake.starts[1]).toMatchObject({ resumeSessionId: "ext-1", model: "big", effort: "high", prompt: "three" });
    fake.emitOld({ type: "exit", code: 0 }); // the replaced run's late exit doesn't end the chat
    await tick();
    expect((await chat()).active).toBe(true);
    expect((await chat())).toMatchObject({ model: "big", effort: "high" });
  });

  it("keeps the latest usage and task list, and compacts between turns only", async () => {
    const { fake, post, chat } = await setup(() => true);
    fake.emit({ type: "usage", usage: { contextTokens: 5000, model: "big" } });
    fake.emit({ type: "usage", usage: { contextWindow: 200000, costUsd: 0.12 } });
    fake.emit({ type: "todos", todos: [{ text: "x", status: "in_progress" }] });
    expect((await chat()).usage).toEqual({ contextTokens: 5000, model: "big", contextWindow: 200000, costUsd: 0.12 });
    expect((await chat()).todos).toEqual([{ text: "x", status: "in_progress" }]);
    expect((await post("/api/chat/fake%3Aext-1/compact")).status).toBe(409); // still in the first turn
    fake.emit({ type: "turn_end", ok: true });
    expect((await post("/api/chat/fake%3Aext-1/compact")).status).toBe(200);
    expect(fake.log).toContain("compact");
  });
});
