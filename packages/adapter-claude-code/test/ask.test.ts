import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgenterEvent, ChatRun, ChatStreamEvent } from "@agenters/core";
import { claudeAsk, claudeChat } from "../src/chat.js";
import { claudeCodeAdapter } from "../src/index.js";

const FAKE = path.join(import.meta.dirname, "fixtures/fake-claude-ask.mjs");

function start(prompt: "ask" | "plan") {
  process.env.AGENTERS_CLAUDE_BIN = FAKE;
  const events: ChatStreamEvent[] = [];
  const run = claudeChat.start({ cwd: process.cwd(), prompt });
  run.on((e) => events.push(e));
  const next = <T extends ChatStreamEvent>(pred: (e: ChatStreamEvent) => boolean) =>
    new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(events)}`)), 5000);
      const check = () => {
        const e = events.find(pred);
        if (e) return (clearTimeout(t), events.splice(events.indexOf(e), 1), resolve(e as T));
        setTimeout(check, 10);
      };
      check();
    });
  const said = (prefix: string) =>
    next<Extract<ChatStreamEvent, { type: "message" }>>((e) => e.type === "message" && e.message.blocks.some((b) => b.type === "text" && b.text.startsWith(prefix))).then(
      (e) => (e.message.blocks[0] as { text: string }).text.slice(prefix.length + 1),
    );
  return { run, next, said };
}

describe("Claude Code questions and plans", () => {
  let run: ChatRun | undefined;
  afterEach(() => {
    run?.close();
    delete process.env.AGENTERS_CLAUDE_BIN;
  });

  it("turns AskUserQuestion and ExitPlanMode into cards, and nothing else", () => {
    expect(claudeAsk("AskUserQuestion", { questions: [{ question: "Q?", header: "H", options: [{ label: "A", description: "d" }], multiSelect: true }] })).toEqual({
      kind: "questions",
      questions: [{ id: "Q?", question: "Q?", header: "H", multiSelect: true, allowOther: true, options: [{ label: "A", description: "d" }] }],
    });
    expect(claudeAsk("ExitPlanMode", { plan: "# P" })).toEqual({ kind: "plan", plan: "# P" });
    expect(claudeAsk("Bash", { command: "ls" })).toBeUndefined();
    expect(claudeAsk("AskUserQuestion", { questions: "nope" })).toBeUndefined();
  });

  it("answers a question the way Claude Code reads it (labels joined per question)", async () => {
    const c = start("ask");
    run = c.run;
    const p = await c.next<Extract<ChatStreamEvent, { type: "permission" }>>((e) => e.type === "permission");
    expect(p.ask?.kind).toBe("questions");
    run.answerPermission!(p.requestId, "allow", undefined, { answers: { "Pick a colour": ["Blue"] } });
    const r = JSON.parse(await c.said("RESPONSE"));
    expect(r.behavior).toBe("allow");
    expect(r.updatedInput.answers).toEqual({ "Pick a colour": "Blue" });
    expect(r.updatedInput.questions).toHaveLength(1);
  });

  it("approves a plan, then switches to the mode the user picked", async () => {
    const c = start("plan");
    run = c.run;
    const p = await c.next<Extract<ChatStreamEvent, { type: "permission" }>>((e) => e.type === "permission");
    expect(p.ask).toEqual({ kind: "plan", plan: "# Plan\n1. Do it" });
    run.answerPermission!(p.requestId, "allow", undefined, { mode: "acceptEdits" });
    expect(JSON.parse(await c.said("RESPONSE")).behavior).toBe("allow");
    expect(await c.said("MODE")).toBe("acceptEdits");
  });

  it("keeps planning with the user's feedback", async () => {
    const c = start("plan");
    run = c.run;
    const p = await c.next<Extract<ChatStreamEvent, { type: "permission" }>>((e) => e.type === "permission");
    run.answerPermission!(p.requestId, "deny", "Also add tests");
    expect(JSON.parse(await c.said("RESPONSE"))).toEqual({ behavior: "deny", message: "Also add tests" });
  });

  it("answers a terminal chat's question through its hook", () => {
    const ev = { type: "permission.request", tool: "AskUserQuestion", payload: { tool_input: { questions: [{ question: "Q?", options: [{ label: "A" }, { label: "B" }], multiSelect: true }] } } } as unknown as AgenterEvent;
    expect(claudeCodeAdapter.hooks.askFor!(ev)?.kind).toBe("questions");
    const out = claudeCodeAdapter.hooks.approvalOutput!(ev, "allow", undefined, { answers: { "Q?": ["A", "B"] } }) as { hookSpecificOutput: { decision: { behavior: string; updatedInput: { answers: object } } } };
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
    expect(out.hookSpecificOutput.decision.updatedInput.answers).toEqual({ "Q?": "A, B" });
  });
});

describe("Claude Code task list", () => {
  it("reads TodoWrite's list", async () => {
    const { todosOf } = await import("../src/chat.js");
    expect(todosOf({ todos: [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }, { content: "c", status: "weird" }, { nope: 1 }] })).toEqual([
      { text: "a", status: "completed" },
      { text: "b", status: "in_progress" },
      { text: "c", status: "pending" },
    ]);
    expect(todosOf(undefined)).toEqual([]);
  });
});

describe("Claude's model list", () => {
  it("reads the initialize response's models: aliases, versions under More models, each with its own efforts", async () => {
    const { claudeModelsFrom } = await import("../src/chat.js");
    expect(
      claudeModelsFrom([
        { value: "opus", displayName: "Opus 5.5", description: "For complex work", supportsEffort: true, supportedEffortLevels: ["low", "high", "max"] },
        { value: "claude-opus-4-8", displayName: "Opus 4.8", overflow: true, supportsEffort: true, supportedEffortLevels: ["low", "high"] },
        { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", overflow: true, supportsThinkingOff: true },
        { displayName: "no id" },
      ]),
    ).toEqual([
      { id: "opus", label: "Opus 5.5", description: "For complex work", efforts: ["low", "high", "max"], more: undefined },
      { id: "claude-opus-4-8", label: "Opus 4.8", description: undefined, efforts: ["low", "high"], more: true },
      { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", description: undefined, efforts: undefined, more: true },
    ]);
    expect(claudeModelsFrom(undefined)).toEqual([]);
  });
});
