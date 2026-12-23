import { describe, expect, it } from "vitest";
import type { PuppetRun, Workstream } from "@agenters/shared";
import { attentionOf, moveTicket, planEdits, stepsOf } from "../src/puppet/model";

const ws = (id: string, status: Workstream["status"], over: Partial<Workstream> = {}): Workstream => ({ id, name: id.toUpperCase(), tickets: [id], branch: `pm/${id}`, status, messages: 0, supervisions: 0, ...over });
const run = (status: PuppetRun["status"], workstreams: Workstream[], over: Partial<PuppetRun> = {}): PuppetRun =>
  ({ id: "r", source: "linear", createdAt: "", updatedAt: "", project: "/p", agent: "a", push: true, planGate: true, updateTracker: false, tickets: [{ id: "1", identifier: "A", title: "a", labels: [] }, { id: "2", identifier: "B", title: "b", labels: [] }], status, workstreams, log: [], ...over }) as PuppetRun;

describe("puppet model", () => {
  it("lists what needs you, plans first", () => {
    const a = attentionOf([run("running", [ws("a", "review"), ws("b", "needs-you", { question: { text: "Which?", kind: "question" } })]), run("awaiting-plan", [])]);
    expect(a.map((x) => [x.kind, x.text])).toEqual([["plan", "Approve the plan for 2 tickets"], ["question", "Which?"], ["review", "Review A"]]);
  });

  it("shows the pipeline step by step", () => {
    const states = (r: PuppetRun) => stepsOf(r).map((s) => s.state);
    expect(states(run("analyzing", []))).toEqual(["done", "active", "pending", "pending", "pending", "pending"]);
    expect(states(run("awaiting-plan", [ws("a", "waiting")], { analysis: { summary: "", dependencies: [], conflicts: [] } }))).toEqual(["done", "done", "attention", "pending", "pending", "pending"]);
    const r = run("running", [ws("a", "working", { variantId: "v" }), ws("b", "review", { variantId: "w" })], { analysis: { summary: "", dependencies: [], conflicts: [] } });
    expect(states(r)).toEqual(["done", "done", "done", "active", "attention", "pending"]);
    expect(stepsOf(r)[3]!.sub).toBe("1 of 2 working");
    const one = run("done", [ws("a", "closed", { variantId: "v" })], { tickets: [{ id: "1", identifier: "A", title: "a", labels: [] }] });
    expect(states(one)).toEqual(["done", "skipped", "done", "done", "done", "done"]);
  });

  it("moves tickets between workstreams and drops empty ones", () => {
    const r = run("awaiting-plan", [ws("a", "waiting"), ws("b", "waiting", { after: ["a"] })]);
    const e = planEdits(r);
    expect(e).toEqual([{ name: "A", tickets: ["a"], after: undefined }, { name: "B", tickets: ["b"], after: ["A"] }]);
    expect(moveTicket(e, "a", 1)).toEqual([{ name: "B", tickets: ["b", "a"], after: [] }]);
    expect(moveTicket(e, "b", 2).map((x) => x.tickets)).toEqual([["a"], ["b"]]);
  });
});
