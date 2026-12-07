import { afterEach, describe, expect, it } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStreamEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: true, timeoutSec: 2 } };
const auth = { authorization: "Bearer t", "content-type": "application/json" };

/** A fake agent whose run asks for permission whenever the test tells it to. */
function fakeAdapter() {
  const answers: { requestId: string; decision: string; reply?: unknown }[] = [];
  let emit: (ev: ChatStreamEvent) => void = () => {};
  const run: ChatRun = {
    sessionId: "ext-1",
    pid: undefined,
    send() {},
    interrupt() {},
    close() {},
    answerPermission(requestId, decision, _message, reply) {
      answers.push(reply ? { requestId, decision, reply } : { requestId, decision });
    },
    on(l) {
      emit = l;
      queueMicrotask(() => l({ type: "started", sessionId: "ext-1", cwd: process.cwd() }));
      return () => {};
    },
  };
  const adapter: AgentAdapter = {
    id: "fake",
    displayName: "Fake",
    chat: { available: () => ({ ok: true, command: "fake" }), start: () => run },
  };
  const ask = (requestId: string, tool: string) => emit({ type: "permission", requestId, tool, summary: `${tool}: x`, input: {} });
  const question = (requestId: string) =>
    emit({ type: "permission", requestId, tool: "AskUserQuestion", summary: "Pick one", input: {}, ask: { kind: "questions", questions: [{ id: "Q", question: "Q", options: [{ label: "A" }] }] } });
  return { adapter, answers, ask, question };
}

let daemon: Daemon;
afterEach(() => daemon.close());

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("chat permissions", () => {
  it("asks in Agenters, and 'Allow everything' answers open and later requests", async () => {
    const fake = fakeAdapter();
    daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    expect((await fetch(`${base}/api/chat`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "fake", cwd: process.cwd(), text: "hi" }) })).status).toBe(200);
    await tick();

    fake.ask("r1", "Bash");
    fake.ask("r2", "Read");
    await tick();
    const { approvals } = await (await fetch(`${base}/api/approvals`, { headers: auth })).json();
    expect(approvals).toHaveLength(2);
    expect(approvals[0].canRemember).toBe(true);

    const first = approvals.find((a: { tool: string }) => a.tool === "Bash");
    await fetch(`${base}/api/approvals/${first.id}`, { method: "POST", headers: auth, body: JSON.stringify({ decision: "allow", scope: "all" }) });
    await tick();
    expect(fake.answers.map((a) => a.decision)).toEqual(["allow", "allow"]);

    fake.ask("r3", "Write");
    await tick();
    expect(fake.answers).toContainEqual({ requestId: "r3", decision: "allow" });
    expect((await (await fetch(`${base}/api/approvals`, { headers: auth })).json()).approvals).toHaveLength(0);
  });

  it("'Always allow <tool>' only covers that tool", async () => {
    const fake = fakeAdapter();
    daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    await fetch(`${base}/api/chat`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "fake", cwd: process.cwd(), text: "hi" }) });
    await tick();
    fake.ask("r1", "Bash");
    await tick();
    const [a] = (await (await fetch(`${base}/api/approvals`, { headers: auth })).json()).approvals;
    await fetch(`${base}/api/approvals/${a.id}`, { method: "POST", headers: auth, body: JSON.stringify({ decision: "allow", scope: "tool" }) });
    fake.ask("r2", "Bash");
    fake.ask("r3", "Edit");
    await tick();
    expect(fake.answers.map((x) => x.requestId)).toEqual(["r1", "r2"]);
    expect((await (await fetch(`${base}/api/approvals`, { headers: auth })).json()).approvals.map((x: { tool: string }) => x.tool)).toEqual(["Edit"]);
  });

  it("never answers a question for the user, even with 'Allow everything', and passes the answers through", async () => {
    const fake = fakeAdapter();
    daemon = createDaemon({ store: new Store(":memory:"), config: structuredClone(config), adapters: new Map([["fake", fake.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    await fetch(`${base}/api/chat`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "fake", cwd: process.cwd(), text: "hi" }) });
    await tick();
    fake.ask("r1", "Bash");
    fake.question("q1");
    await tick();
    const list = (await (await fetch(`${base}/api/approvals`, { headers: auth })).json()).approvals as { id: string; tool: string; ask?: unknown; canRemember?: boolean }[];
    const bash = list.find((a) => a.tool === "Bash")!;
    const q = list.find((a) => a.ask)!;
    expect(q.canRemember).toBe(false);
    await fetch(`${base}/api/approvals/${bash.id}`, { method: "POST", headers: auth, body: JSON.stringify({ decision: "allow", scope: "all" }) });
    fake.question("q2");
    await tick();
    expect(fake.answers.map((a) => a.requestId)).toEqual(["r1"]);
    expect((await (await fetch(`${base}/api/approvals`, { headers: auth })).json()).approvals).toHaveLength(2);
    await fetch(`${base}/api/approvals/${q.id}`, { method: "POST", headers: auth, body: JSON.stringify({ decision: "allow", reply: { answers: { Q: ["A"] } } }) });
    await tick();
    expect(fake.answers).toContainEqual({ requestId: "q1", decision: "allow", reply: { answers: { Q: ["A"] } } });
  });
});
