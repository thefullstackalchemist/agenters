/**
 * Run a project's tests in a folder (a variant), when there's an obvious way to: the package manager's `test`
 * script, `cargo test`, `go test ./...`, `make test` or pytest. Only when its dependencies are there: a variant
 * copied without ignored files has no node_modules, and a run would fail for the wrong reason.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { platform } from "@agenters/core";
import type { TestResult } from "@agenters/shared";

const TIMEOUT_MS = 10 * 60_000;
const OUTPUT_LINES = 60;

type Detected = { cmd: string; args: string[] } | { skipped: string };

export function detectTests(dir: string): Detected {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (has("package.json")) {
    let scripts: Record<string, string> = {};
    try {
      scripts = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).scripts ?? {};
    } catch {
      return { skipped: "package.json can't be read" };
    }
    if (scripts.test && !/no test specified/.test(scripts.test)) {
      if (!has("node_modules")) return { skipped: "dependencies aren't installed in the variant" };
      const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun" : "npm";
      return { cmd: pm, args: ["test"] };
    }
  }
  if (has("Cargo.toml")) return { cmd: "cargo", args: ["test", "--quiet"] };
  if (has("go.mod")) return { cmd: "go", args: ["test", "./..."] };
  if (has("Makefile") && /^test:/m.test(fs.readFileSync(path.join(dir, "Makefile"), "utf8"))) return { cmd: "make", args: ["test"] };
  if (has("pytest.ini") || has("conftest.py") || (has("pyproject.toml") && /pytest/.test(fs.readFileSync(path.join(dir, "pyproject.toml"), "utf8"))))
    return { cmd: "python3", args: ["-m", "pytest", "-q"] };
  return { skipped: "no test command found" };
}

/** Run the tests; never throws (a failure to start is a skipped result). */
export function runTests(dir: string, env: Record<string, string> = {}): Promise<TestResult> {
  const d = detectTests(dir);
  if ("skipped" in d) return Promise.resolve({ skipped: d.skipped });
  const bin = platform.findExecutable(d.cmd);
  const command = [d.cmd, ...d.args].join(" ");
  if (!bin) return Promise.resolve({ command, skipped: `${d.cmd} isn't installed` });
  const started = Date.now();
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(bin, d.args, { cwd: dir, env: { ...process.env, ...env, CI: "1", FORCE_COLOR: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (b: Buffer) => {
      out += b.toString("utf8");
      if (out.length > 400_000) out = out.slice(-200_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      out += `\n(stopped after ${TIMEOUT_MS / 60_000} minutes)`;
      child.kill("SIGTERM");
    }, TIMEOUT_MS);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      const tail = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n").slice(-6000);
      resolve({ command, ok, output: tail, durationMs: Date.now() - started });
    };
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ command, skipped: `couldn't start: ${e.message}` });
    });
    child.on("close", (code) => done(code === 0));
  });
}
