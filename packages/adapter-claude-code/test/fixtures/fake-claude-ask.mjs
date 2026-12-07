#!/usr/bin/env node
// Stand-in for `claude` in stream-json mode, asking the way Claude Code 2.1 does: AskUserQuestion and
// ExitPlanMode arrive as can_use_tool requests. Whatever comes back is echoed as an assistant message.
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const say = (text) => out({ type: "assistant", message: { id: `m${Math.random()}`, role: "assistant", content: [{ type: "text", text }] } });
out({ type: "system", subtype: "init", session_id: "s1", cwd: process.cwd(), permissionMode: "plan" });
const QUESTIONS = { questions: [{ question: "Pick a colour", header: "Colour", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cool" }], multiSelect: false }] };
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "user") {
    const what = m.message.content;
    out({ type: "control_request", request_id: `r-${what}`, request: { subtype: "can_use_tool", tool_name: what === "plan" ? "ExitPlanMode" : "AskUserQuestion", input: what === "plan" ? { plan: "# Plan\n1. Do it" } : QUESTIONS } });
  } else if (m.type === "control_response") say(`RESPONSE ${JSON.stringify(m.response.response)}`);
  else if (m.type === "control_request" && m.request?.subtype === "set_permission_mode") {
    say(`MODE ${m.request.mode}`);
    out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } } });
  }
});
