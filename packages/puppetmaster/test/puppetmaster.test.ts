import { describe, expect, it, vi } from "vitest";
import type { PuppetRun, Ticket } from "@agenters/shared";
import { MAX_MESSAGES, Puppetmaster, analysisPrompt, implementPrompt, parseDecision, parsePlan, supervisePrompt, type PuppetHost } from "../src/index.js";

const ticket = (n: number, title = `Ticket ${n}`): Ticket => ({ id: `id-${n}`, identifier: `ENG-${n}`, title, description: `Do thing ${n}`, labels: [] });
const T = [ticket(1, "Add login"), ticket(2, "Login rate limit"), ticket(3, "Dark mode")];
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};
const json = (o: unknown) => "```json\n" + JSON.stringify(o) + "\n```";

describe("parsePlan", () => {
  it("reads the last json block and checks it against the tickets", () => {
    const text = `The login tickets clash.\n\n${json({
      summary: "Two areas.",
      dependencies: [{ ticket: "eng-2", dependsOn: "ENG-1", note: "builds on login" }, { ticket: "ENG-9", dependsOn: "ENG-1" }],
      conflicts: [{ tickets: ["ENG-1", "ENG-2"], note: "same file" }],
      workstreams: [
        { name: "Login", tickets: ["ENG-1", "ENG-2", "ENG-9"], notes: "1 then 2" },
        { name: "Dup", tickets: ["ENG-2"] },
      ],
    })}`;
    const p = parsePlan(text, T)!;
    expect(p.workstreams).toEqual([
      { name: "Login", tickets: ["ENG-1", "ENG-2"], notes: "1 then 2" },
      { name: "Dark mode", tickets: ["ENG-3"], notes: "Not placed by the analysis; implemented on its own." },
    ]);
    expect(p.analysis).toEqual({ summary: "Two areas.", dependencies: [{ ticket: "ENG-2", dependsOn: "ENG-1", note: "builds on login" }], conflicts: [{ tickets: ["ENG-1", "ENG-2"], note: "same file" }] });
  });

  it("keeps 'after' only for real workstreams and drops cycles", () => {
    const p = parsePlan(json({ workstreams: [{ name: "A", tickets: ["ENG-1"], after: ["B"] }, { name: "B", tickets: ["ENG-2"], after: ["A"] }, { name: "C", tickets: ["ENG-3"], after: ["A", "Nope", "C"] }] }), T)!;
    expect(p.workstreams.map((w) => w.after)).toEqual([undefined, ["A"], ["A"]]);
  });

  it("returns undefined without a plan", () => {
    expect(parsePlan("I couldn't decide.", T)).toBeUndefined();
    expect(parsePlan("```json\n{ nope\n```", T)).toBeUndefined();
  });

  it("puts every ticket in the prompts", () => {
    expect(analysisPrompt(T)).toContain("### ENG-3: Dark mode");
    const p = implementPrompt({ tickets: [T[0]!], branch: "pm/eng-1", push: true, analysis: { summary: "S", dependencies: [], conflicts: [] }, others: [{ name: "Dark", tickets: ["ENG-3"] }], startsFrom: "pm/base" });
    expect(p).toContain("pm/eng-1");
    expect(p).toContain("Dark (ENG-3)");
    expect(p).toContain("starts from `pm/base`");
  });
});

describe("the supervisor's decisions", () => {
  it("reads each action, and nothing else", () => {
    expect(parseDecision(`Looks unfinished.\n${json({ action: "message", kind: "send_back", message: "Fix the test", reason: "test fails" })}`)).toEqual({ action: "message", kind: "send_back", message: "Fix the test", reason: "test fails" });
    expect(parseDecision(json({ action: "message", kind: "weird", message: "x" }))).toMatchObject({ kind: "nudge" });
    expect(parseDecision(json({ action: "escalate", question: "Which API?", suggestions: ["v1", "v2", 3] }))).toEqual({ action: "escalate", question: "Which API?", suggestions: ["v1", "v2"], reason: "" });
    expect(parseDecision(json({ action: "ready", summary: "## Done" }))).toEqual({ action: "ready", summary: "## Done", reason: "" });
    expect(parseDecision(json({ action: "rm -rf" }))).toBeUndefined();
    expect(parseDecision("no json")).toBeUndefined();
  });

  it("briefs it with the work, the tests and overlaps", () => {
    const p = supervisePrompt({ tickets: [T[0]!], workstream: { name: "Login", branch: "pm/x" }, commits: 2, uncommitted: [], diff: "+x", tests: { command: "npm test", ok: false, output: "1 failed" }, overlaps: [{ workstream: "Theme", files: ["a.ts"] }], history: ["supervisor: Nudged"], messagesLeft: 3 });
    expect(p).toContain("FAILED");
    expect(p).toContain("Theme (a.ts)");
    expect(p).toContain("3 more message(s)");
  });
});

/** A host whose agents are scripted: `decide` gives the supervisor's answers in order. */
function fakeHost(over: Partial<PuppetHost> & { plan?: unknown; decide?: unknown[] } = {}) {
  let n = 0;
  const started: { branch: string; prompt: string; from?: string }[] = [];
  const messages: [string, string][] = [];
  const decisions = [...(over.decide ?? [])];
  const state = new Map<string, { ahead: number; dirty: string[] }>();
  const host: PuppetHost = {
    think: async (o) => (o.instructions.includes("analyst") ? json(over.plan ?? { summary: "S", workstreams: [{ name: "Login", tickets: ["ENG-1", "ENG-2"] }, { name: "Dark", tickets: ["ENG-3"] }] }) : json(decisions.shift() ?? { action: "ready", summary: "Done." })),
    branchFree: async (_p, b) => b !== "pm/eng-1-add-login",
    startWorkstream: async (o) => {
      started.push(o);
      const id = `v${++n}`;
      state.set(id, { ahead: 1, dirty: [] });
      return { variantId: id };
    },
    inspect: async (id) => ({ exists: true, path: `/v/${id}`, ...state.get(id)! }),
    diff: async () => ({ stat: "1 file", patch: "+x", files: ["a.ts"] }),
    test: vi.fn(async () => ({ command: "npm test", ok: true })),
    lastMessage: () => "Done.",
    message: async (id, text) => void messages.push([id, text]),
    shareBranch: vi.fn(async (id: string) => `branch-of-${id}`),
    close: vi.fn(async () => ({ pushedTo: "origin/x", prUrl: "https://github.com/o/r/pull/new/x" })),
    discard: vi.fn(async () => {}),
    updateTickets: vi.fn(async () => {}),
    stop: vi.fn(),
    ...over,
  };
  const pm = new Puppetmaster(host, { load: () => [], save: () => {} });
  return { pm, host, started, messages, state };
}

describe("Puppetmaster", () => {
  it("one ticket: works, gets supervised, waits for your review, closes", async () => {
    const { pm, started, host } = fakeHost();
    const run = pm.start({ source: "linear", tickets: [T[0]!], project: "/p", agent: "claude-code", updateTracker: true });
    await settle();
    expect(run.status).toBe("running");
    expect(run.planGate).toBe(false);
    expect(started.map((s) => s.branch)).toEqual(["pm/eng-1-add-login-2"]);
    pm.agentStarted("v1", "claude-code:s1");
    await pm.agentStopped("v1");
    const ws = run.workstreams[0]!;
    expect(ws).toMatchObject({ status: "review", summary: "Done.", tests: { ok: true }, files: ["a.ts"], supervisions: 1 });
    expect(host.test).toHaveBeenCalledOnce();
    await pm.approve(run.id, ws.id);
    expect(ws).toMatchObject({ status: "closed", pushedTo: "origin/x", prUrl: "https://github.com/o/r/pull/new/x" });
    expect(host.updateTickets).toHaveBeenCalledWith("linear", [T[0]], expect.stringContaining("pm/eng-1-add-login-2"));
    expect(run.status).toBe("done");
    expect(run.log.map((e) => e.actor)).toEqual(["you", "puppetmaster", "puppetmaster", "supervisor", "you", "puppetmaster", "puppetmaster"]);
  });

  it("a group waits at the plan gate; your edited plan starts the workers", async () => {
    const { pm, started } = fakeHost();
    const run = pm.start({ source: "linear", tickets: T, project: "/p", agent: "a" });
    await settle();
    expect(run.status).toBe("awaiting-plan");
    expect(started).toHaveLength(0);
    await expect(pm.approvePlan(run.id, [{ name: "All", tickets: ["ENG-1", "ENG-2"] }])).rejects.toThrow(/exactly one/);
    await pm.approvePlan(run.id, [{ name: "Login", tickets: ["ENG-1"] }, { name: "Rest", tickets: ["ENG-2", "ENG-3"] }]);
    expect(run.workstreams.map((w) => w.tickets)).toEqual([["ENG-1"], ["ENG-2", "ENG-3"]]);
    expect(started).toHaveLength(2);
    expect(started[1]!.prompt).toContain("Login (ENG-1)");
  });

  it("the supervisor nudges and sends back until it's ready; it never trusts 'ready' with uncommitted files", async () => {
    const { pm, messages, state } = fakeHost({ decide: [{ action: "message", kind: "nudge", message: "Commit it", reason: "uncommitted" }, { action: "ready", summary: "ok" }, { action: "ready", summary: "ok now" }] });
    const run = pm.start({ source: "linear", tickets: [T[2]!], project: "/p", agent: "a" });
    await settle();
    state.set("v1", { ahead: 0, dirty: ["a.ts"] });
    await pm.agentStopped("v1");
    expect(messages).toEqual([["v1", "Commit it"]]);
    expect(run.workstreams[0]).toMatchObject({ status: "working", messages: 1 });
    await pm.agentStopped("v1"); // still dirty: "ready" becomes a nudge
    expect(messages[1]![1]).toMatch(/aren't committed/);
    state.set("v1", { ahead: 1, dirty: [] });
    await pm.agentStopped("v1");
    expect(run.workstreams[0]).toMatchObject({ status: "review", summary: "ok now" });
  });

  it("asks you when it must, and your reply goes to the worker", async () => {
    const { pm, messages } = fakeHost({ decide: [{ action: "escalate", question: "Which theme API?", suggestions: ["CSS vars", "Tailwind"] }] });
    const run = pm.start({ source: "linear", tickets: [T[2]!], project: "/p", agent: "a" });
    await settle();
    await pm.agentStopped("v1");
    const ws = run.workstreams[0]!;
    expect(ws).toMatchObject({ status: "needs-you", question: { kind: "question", text: "Which theme API?", suggestions: ["CSS vars", "Tailwind"] } });
    await pm.reply(run.id, ws.id, "CSS vars");
    expect(messages).toEqual([["v1", "CSS vars"]]);
    expect(ws.status).toBe("working");
  });

  it("hands over when the message budget is spent", async () => {
    const decide = Array.from({ length: MAX_MESSAGES + 1 }, () => ({ action: "message", kind: "nudge", message: "again" }));
    const { pm, messages } = fakeHost({ decide });
    const run = pm.start({ source: "linear", tickets: [T[2]!], project: "/p", agent: "a" });
    await settle();
    for (let i = 0; i <= MAX_MESSAGES; i++) await pm.agentStopped("v1");
    expect(messages).toHaveLength(MAX_MESSAGES);
    expect(run.workstreams[0]).toMatchObject({ status: "needs-you", question: { kind: "budget", suggestions: ["again"] } });
  });

  it("a workstream that waits for another starts from its branch once it's ready", async () => {
    const plan = { summary: "S", workstreams: [{ name: "Login", tickets: ["ENG-1"] }, { name: "Limit", tickets: ["ENG-2"], after: ["Login"] }, { name: "Dark", tickets: ["ENG-3"] }] };
    const { pm, started, host } = fakeHost({ plan });
    const run = pm.start({ source: "linear", tickets: T, project: "/p", agent: "a", planGate: false });
    await settle();
    expect(started.map((s) => s.branch)).toEqual(["pm/eng-1-add-login-2", "pm/eng-3-dark-mode"]); // Limit waits
    expect(run.workstreams[1]!.status).toBe("waiting");
    await pm.agentStopped("v1"); // Login → review
    expect(host.shareBranch).toHaveBeenCalledWith("v1");
    expect(started[2]).toMatchObject({ from: "branch-of-v1" });
    expect(started[2]!.prompt).toContain("starts from `branch-of-v1`");
  });

  it("discarding a prerequisite asks you about what waited for it", async () => {
    const plan = { summary: "S", workstreams: [{ name: "Login", tickets: ["ENG-1"] }, { name: "Limit", tickets: ["ENG-2"], after: ["Login"] }] };
    const { pm, started, host } = fakeHost({ plan });
    const run = pm.start({ source: "linear", tickets: [T[0]!, T[1]!], project: "/p", agent: "a", planGate: false });
    await settle();
    await pm.discard(run.id, run.workstreams[0]!.id);
    expect(host.discard).toHaveBeenCalledWith("v1");
    expect(run.workstreams[1]).toMatchObject({ status: "needs-you", question: { kind: "blocked" } });
    await pm.superviseNow(run.id, run.workstreams[1]!.id);
    expect(started).toHaveLength(2);
    expect(run.workstreams[1]!.status).toBe("starting");
  });

  it("fails a run whose analysis has no plan, and refuses too many tickets", async () => {
    const { pm } = fakeHost({ think: async () => "no idea" });
    const run = pm.start({ source: "linear", tickets: [T[0]!, T[1]!], project: "/p", agent: "a" });
    await settle();
    expect(run).toMatchObject({ status: "failed", analysisText: "no idea" });
    expect(() => pm.start({ source: "linear", tickets: Array.from({ length: 16 }, (_, i) => ticket(i + 10)), project: "/p", agent: "a" })).toThrow(/up to 15/);
  });

  it("stops workers on cancel and recovers after a restart", async () => {
    const { pm, host } = fakeHost();
    const run = pm.start({ source: "linear", tickets: [T[0]!], project: "/p", agent: "a" });
    await settle();
    pm.cancel(run.id);
    expect(host.stop).toHaveBeenCalledWith("v1");
    expect(run.workstreams[0]!.status).toBe("cancelled");
    const old = { id: "r", source: "linear", createdAt: "", updatedAt: "", project: "/p", agent: "a", push: true, tickets: [], status: "running", workstreams: [{ id: "w", name: "n", tickets: [], branch: "b", status: "supervising", sessionId: "s" }] } as unknown as PuppetRun;
    const again = new Puppetmaster(fakeHost().host, { load: () => [old], save: () => {} });
    again.recover();
    expect(again.get("r")!.workstreams[0]).toMatchObject({ status: "needs-you", messages: 0, question: { kind: "blocked" } });
    expect(again.get("r")!.log).toEqual([]);
  });
});
