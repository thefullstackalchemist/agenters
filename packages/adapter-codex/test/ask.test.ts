import { describe, expect, it } from "vitest";
import { codexQuestions, elicitationAsk } from "../src/chat.js";

describe("Codex questions and MCP forms", () => {
  it("maps request_user_input questions, with free text and secrets", () => {
    expect(
      codexQuestions({
        questions: [
          { id: "env", header: "Env", question: "Which environment?", isOther: false, isSecret: false, options: [{ label: "staging", description: "safe" }] },
          { id: "tok", header: "Token", question: "Paste a token", isOther: false, isSecret: true, options: null },
        ],
      }),
    ).toEqual({
      kind: "questions",
      questions: [
        { id: "env", header: "Env", question: "Which environment?", allowOther: false, secret: false, options: [{ label: "staging", description: "safe" }] },
        { id: "tok", header: "Token", question: "Paste a token", allowOther: true, secret: true, options: [] },
      ],
    });
    expect(codexQuestions({ questions: [] })).toBeUndefined();
  });

  it("maps an MCP form's fields and a URL request", () => {
    const form = elicitationAsk({
      serverName: "jira",
      mode: "form",
      message: "Create the ticket?",
      requestedSchema: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", title: "Title" },
          points: { type: "integer" },
          urgent: { type: "boolean", default: true },
          kind: { type: "string", oneOf: [{ const: "bug", title: "Bug" }, { const: "task", title: "Task" }] },
          size: { type: "string", enum: ["s", "m"], enumNames: ["Small", "Medium"] },
          tags: { type: "array", items: { enum: ["ui", "api"] } },
        },
      },
    });
    expect(form).toMatchObject({ kind: "form", source: "jira", message: "Create the ticket?" });
    const f = form!.kind === "form" ? form!.fields : [];
    expect(f.map((x) => [x.key, x.kind, !!x.required])).toEqual([
      ["title", "text", true],
      ["points", "number", false],
      ["urgent", "boolean", false],
      ["kind", "choice", false],
      ["size", "choice", false],
      ["tags", "choices", false],
    ]);
    expect(f[3]!.options).toEqual([{ value: "bug", label: "Bug" }, { value: "task", label: "Task" }]);
    expect(f[4]!.options![1]).toEqual({ value: "m", label: "Medium" });
    expect(f[2]!.default).toBe(true);
    expect(elicitationAsk({ serverName: "x", mode: "url", message: "Sign in", url: "https://x.test/auth", elicitationId: "e" })).toEqual({ kind: "url", source: "x", message: "Sign in", url: "https://x.test/auth" });
  });
});

describe("Codex plan steps", () => {
  it("become a task list", async () => {
    const { codexTodos } = await import("../src/chat.js");
    expect(codexTodos([{ step: "Read", status: "completed" }, { step: "Edit", status: "inProgress" }, { step: "Test", status: "pending" }])).toEqual([
      { text: "Read", status: "completed" },
      { text: "Edit", status: "in_progress" },
      { text: "Test", status: "pending" },
    ]);
  });
});
