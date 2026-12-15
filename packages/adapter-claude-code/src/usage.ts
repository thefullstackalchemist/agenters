/**
 * Plan usage, read by running Claude Code's own `/usage` command headless. `/usage` is answered locally
 * (no model call). We pass --no-session-persistence so no transcript is written, and disable hooks for
 * the probe so it never shows up as a session. The text format isn't documented: we parse the
 * "<label>: N% used · … · resets <when>" lines (other parts, like "2h 5m of 5h", may sit in between) and
 * always keep the raw text as a fallback.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import type { UsageCapability, UsageInfo, UsageLimit } from "@agenters/core";
import { findClaude } from "./chat.js";

const LIMIT_LINE = /^\s*([^:\n]{2,60}):\s*(\d{1,3})% used(.*)$/gm;
const RESETS = /·\s*resets\s+(.+?)\s*(?:·|$)/;

export function parseUsage(text: string): Omit<UsageInfo, "fetchedAt"> {
  const limits: UsageLimit[] = [];
  for (const m of text.matchAll(LIMIT_LINE)) limits.push({ label: m[1]!.trim(), percent: Math.min(100, Number(m[2])), resets: RESETS.exec(m[3] ?? "")?.[1]?.trim() });
  const first = text.split("\n").find((l) => l.trim())?.trim();
  const plan = first && !/\d+% used/.test(first) ? first : undefined;
  return { limits, plan, raw: text.trim() };
}

export const claudeUsage: UsageCapability = {
  fetch(timeoutMs = 25_000): Promise<UsageInfo> {
    const bin = findClaude();
    if (!bin) return Promise.reject(new Error("Claude Code (`claude`) was not found"));
    return new Promise((resolve, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.AGENTERS_DRIVEN;
      const p = spawn(
        bin,
        ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--settings", JSON.stringify({ disableAllHooks: true })],
        { cwd: os.homedir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
      );
      let buf = "";
      let done = false;
      const finish = (err: Error | null, text?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        p.stdin.end();
        setTimeout(() => p.exitCode === null && p.kill(), 3000).unref();
        if (err) reject(err);
        else resolve({ ...parseUsage(text ?? ""), fetchedAt: new Date().toISOString() });
      };
      const timer = setTimeout(() => finish(new Error("timed out reading /usage")), timeoutMs);
      p.on("error", (e) => finish(e));
      p.on("exit", () => finish(new Error("Claude Code exited before answering /usage")));
      p.stdout.setEncoding("utf8");
      p.stdout.on("data", (c: string) => {
        buf += c;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          let o: { type?: string; message?: { content?: unknown }; result?: unknown; is_error?: boolean };
          try {
            o = JSON.parse(line);
          } catch {
            continue;
          }
          if (o.type === "assistant" && Array.isArray(o.message?.content)) {
            const text = (o.message!.content as { type?: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
            if (text) return finish(null, text);
          }
          if (o.type === "result") return finish(o.is_error ? new Error(String(o.result ?? "usage failed")) : null, typeof o.result === "string" ? o.result : "");
        }
      });
      p.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: "/usage" }, parent_tool_use_id: null }) + "\n");
    });
  },
};
