import { describe, expect, it, vi } from "vitest";
import type { PuppetRun, Ticket } from "@agenters/shared";
import { Puppetmaster, analysisPrompt, implementPrompt, parsePlan, type PuppetHost } from "../src/index.js";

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
    const run = pm.start({ source: "linear", tickets: [T[0]!], project: "/p", agent: "claude-code" });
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
    const run = pm.start({ source: "linear", tickets: [T[0]!, T[1]!, T[2]!], project: "/p", agent: "claude-code" });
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
    const run = pm.start({ source: "linear", tickets: [T[2]!], project: "/p", agent: "a", push: true });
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
    const run = pm.start({ source: "linear", tickets: [T[2]!], project: "/p", agent: "a", push: false });
    await flush();
    await pm.agentStopped("v1");
    expect(run.workstreams[0]!.status).toBe("done");
    expect(push).not.toHaveBeenCalled();
  });

  it("fails a run whose analysis has no plan, keeping the text", async () => {
    const { pm } = fakeHost({ analyze: async () => "no idea" });
    const run = pm.start({ source: "linear", tickets: [T[0]!, T[1]!], project: "/p", agent: "a" });
    await flush();
    await flush();
    expect(run).toMatchObject({ status: "failed", analysisText: "no idea" });
  });

  it("refuses too many tickets and stops agents on cancel", async () => {
    const { pm, host } = fakeHost();
    expect(() => pm.start({ source: "linear", tickets: Array.from({ length: 16 }, (_, i) => ticket(i + 10)), project: "/p", agent: "a" })).toThrow(/up to 15/);
    const run = pm.start({ source: "linear", tickets: [T[0]!], project: "/p", agent: "a" });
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

