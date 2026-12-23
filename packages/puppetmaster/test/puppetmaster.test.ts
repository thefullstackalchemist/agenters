import { describe, expect, it, vi } from "vitest";
import type { PuppetRun, Ticket } from "@agenters/shared";
import { LinearClient, Puppetmaster, analysisPrompt, implementPrompt, parsePlan, type PuppetHost } from "../src/index.js";

const ticket = (n: number, title = `Ticket ${n}`): Ticket => ({ id: `id-${n}`, identifier: `ENG-${n}`, title, description: `Do thing ${n}`, labels: [] });
const T = [ticket(1, "Add login"), ticket(2, "Login rate limit"), ticket(3, "Dark mode")];
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("parsePlan", () => {
  it("reads the last json block and checks it against the tickets", () => {
    const text = `The login tickets clash.\n\n\`\`\`json\n${JSON.stringify({
      summary: "Two areas.",
      dependencies: [{ ticket: "eng-2", dependsOn: "ENG-1", note: "builds on login" }, { ticket: "ENG-9", dependsOn: "ENG-1" }],
      conflicts: [{ tickets: ["ENG-1", "ENG-2"], note: "same file" }],
      workstreams: [
        { name: "Login", tickets: ["ENG-1", "ENG-2", "ENG-9"], notes: "1 then 2" },
        { name: "Dup", tickets: ["ENG-2"] },
      ],
    })}\n\`\`\``;
    const p = parsePlan(text, T)!;
    expect(p.workstreams).toEqual([
      { name: "Login", tickets: ["ENG-1", "ENG-2"], notes: "1 then 2" },
      { name: "Dark mode", tickets: ["ENG-3"], notes: "Not placed by the analysis; implemented on its own." },
    ]);
    expect(p.analysis).toEqual({ summary: "Two areas.", dependencies: [{ ticket: "ENG-2", dependsOn: "ENG-1", note: "builds on login" }], conflicts: [{ tickets: ["ENG-1", "ENG-2"], note: "same file" }] });
  });

  it("returns undefined without a plan", () => {
    expect(parsePlan("I couldn't decide.", T)).toBeUndefined();
    expect(parsePlan("```json\n{ nope\n```", T)).toBeUndefined();
  });

  it("puts every ticket in the prompts", () => {
    expect(analysisPrompt(T)).toContain("### ENG-3: Dark mode");
    const p = implementPrompt({ tickets: [T[0]!], branch: "pm/eng-1", push: true, analysis: { summary: "S", dependencies: [], conflicts: [] }, others: [{ name: "Dark", tickets: ["ENG-3"] }] });
    expect(p).toContain("pm/eng-1");
    expect(p).toContain("Dark (ENG-3)");
    expect(p).toContain("don't push");
  });
});

function fakeHost(over: Partial<PuppetHost> = {}) {
  let n = 0;
  const started: { branch: string; prompt: string }[] = [];
  const host: PuppetHost = {
    tickets: async (ids) => ids.map((id) => T.find((t) => t.id === id)!),
    analyze: async () => `\`\`\`json\n${JSON.stringify({ summary: "S", workstreams: [{ name: "Login", tickets: ["ENG-1", "ENG-2"] }, { name: "Dark", tickets: ["ENG-3"] }] })}\n\`\`\``,
    branchFree: async (_p, b) => b !== "pm/eng-1-add-login",
    startWorkstream: async (o) => {
      started.push(o);
      return { variantId: `v${++n}` };
    },
    inspect: async () => ({ exists: true, ahead: 2, dirty: [] }),
    push: async () => "origin/x",
    stop: vi.fn(),
    ...over,
  };
  let saved: PuppetRun[] = [];
  const pm = new Puppetmaster(host, { load: () => [], save: (r) => (saved = r) });
  return { pm, host, started, saved: () => saved };
}

describe("Puppetmaster", () => {
  it("runs one ticket straight away, on a free branch, and pushes when the agent stops with commits", async () => {
    const { pm, started } = fakeHost();
    const run = await pm.start({ ticketIds: ["id-1"], project: "/p", agent: "claude-code" });
    await flush();
    expect(run.status).toBe("running");
    expect(run.analysis).toBeUndefined();
    expect(started.map((s) => s.branch)).toEqual(["pm/eng-1-add-login-2"]);
    pm.agentStarted("v1", "claude-code:s1");
    expect(run.workstreams[0]).toMatchObject({ status: "working", sessionId: "claude-code:s1" });
    await pm.agentStopped("v1");
    expect(run.workstreams[0]).toMatchObject({ status: "pushed", pushedTo: "origin/x", commits: 2 });
    expect(run.status).toBe("done");
  });

  it("analyzes a group, then starts one agent per workstream", async () => {
    const { pm, started } = fakeHost();
    const run = await pm.start({ ticketIds: ["id-1", "id-2", "id-3"], project: "/p", agent: "claude-code" });
    await flush();
    await flush();
    expect(run.analysis?.summary).toBe("S");
    expect(run.workstreams.map((w) => w.tickets)).toEqual([["ENG-1", "ENG-2"], ["ENG-3"]]);
    expect(started).toHaveLength(2);
    expect(started[0]!.prompt).toContain("Dark (ENG-3)");
  });

  it("asks for you when the agent left changes or made no commits, and checks again later", async () => {
    let state = { exists: true, ahead: 0, dirty: ["a.ts"] };
    const { pm } = fakeHost({ inspect: async () => state });
    const run = await pm.start({ ticketIds: ["id-3"], project: "/p", agent: "a", push: true });
    await flush();
    await pm.agentStopped("v1");
    expect(run.workstreams[0]!.status).toBe("needs-you");
    expect(run.status).toBe("running");
    state = { exists: true, ahead: 1, dirty: [] };
    await pm.recheck(run.id, run.workstreams[0]!.id);
    expect(run.workstreams[0]!.status).toBe("pushed");
  });

  it("doesn't push when asked not to", async () => {
    const push = vi.fn();
    const { pm } = fakeHost({ push });
    const run = await pm.start({ ticketIds: ["id-3"], project: "/p", agent: "a", push: false });
    await flush();
    await pm.agentStopped("v1");
    expect(run.workstreams[0]!.status).toBe("done");
    expect(push).not.toHaveBeenCalled();
  });

  it("fails a run whose analysis has no plan, keeping the text", async () => {
    const { pm } = fakeHost({ analyze: async () => "no idea" });
    const run = await pm.start({ ticketIds: ["id-1", "id-2"], project: "/p", agent: "a" });
    await flush();
    await flush();
    expect(run).toMatchObject({ status: "failed", analysisText: "no idea" });
  });

  it("refuses too many tickets and stops agents on cancel", async () => {
    const { pm, host } = fakeHost();
    await expect(pm.start({ ticketIds: Array.from({ length: 16 }, (_, i) => `x${i}`), project: "/p", agent: "a" })).rejects.toThrow(/up to 15/);
    const run = await pm.start({ ticketIds: ["id-1"], project: "/p", agent: "a" });
    await flush();
    pm.cancel(run.id);
    expect(host.stop).toHaveBeenCalledWith("v1");
    expect(run.workstreams[0]!.status).toBe("cancelled");
  });

  it("recovers runs a stopped host left half way", () => {
    const old: PuppetRun = { id: "r", source: "linear", createdAt: "", updatedAt: "", project: "/p", agent: "a", push: true, tickets: [], status: "running", workstreams: [{ id: "w", name: "n", tickets: [], branch: "b", status: "working", sessionId: "s" }] };
    const pm = new Puppetmaster(fakeHost().host, { load: () => [old], save: () => {} });
    pm.recover();
    expect(pm.get("r")!.workstreams[0]!.status).toBe("needs-you");
  });
});

describe("LinearClient", () => {
  it("sends the key as is and maps issues", async () => {
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).authorization).toBe("lin_api_x");
      const body = JSON.parse(String(init.body));
      expect(body.variables.filter).toEqual({ team: { id: { eq: "t1" } }, or: [{ title: { containsIgnoreCase: "ENG-12" } }, { team: { key: { eq: "ENG" } }, number: { eq: 12 } }] });
      return new Response(JSON.stringify({ data: { issues: { nodes: [{ id: "i", identifier: "ENG-12", title: "T", labels: { nodes: [{ name: "bug" }] }, state: { id: "s", name: "Todo", type: "unstarted" } }], pageInfo: { hasNextPage: true, endCursor: "c" } } } }));
    });
    const page = await new LinearClient("lin_api_x", fetchFn as unknown as typeof fetch).issues({ teamId: "t1", q: "ENG-12" });
    expect(page).toEqual({ tickets: [{ id: "i", identifier: "ENG-12", title: "T", description: undefined, url: undefined, priority: undefined, priorityLabel: undefined, branchName: undefined, updatedAt: undefined, state: { id: "s", name: "Todo", type: "unstarted" }, labels: ["bug"], project: undefined, assignee: undefined }], next: "c" });
  });

  it("tells a refused key apart", async () => {
    const fetchFn = async () => new Response(JSON.stringify({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 400 });
    await expect(new LinearClient("bad", fetchFn as unknown as typeof fetch).viewer()).rejects.toMatchObject({ auth: true });
  });
});
