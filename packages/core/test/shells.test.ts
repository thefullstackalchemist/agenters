import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { descendants, platform, shellCommand, shellsOf, tailFile, type ProcInfo } from "../src/index.js";

const proc = (pid: number, ppid: number, command: string, elapsedSec = 60, cpu = 1, rssKb = 2048): ProcInfo => ({ pid, ppid, elapsedSec, cpu, rssKb, command });

describe("agent shells", () => {
  it("reads ps's elapsed time", () => {
    expect(platform.parseElapsed("05:07")).toBe(307);
    expect(platform.parseElapsed("02:05:07")).toBe(7507);
    expect(platform.parseElapsed("32-05:36:32")).toBe(32 * 86400 + 5 * 3600 + 36 * 60 + 32);
  });

  it("finds the command inside Claude's shell wrapper", () => {
    expect(shellCommand("/bin/zsh -c source /x/snapshot.sh && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval 'npm run dev:web' < /dev/null && pwd -P >| /tmp/c")).toBe("npm run dev:web");
    expect(shellCommand(`/bin/zsh -c eval 'echo '\\''hi'\\'' && sleep 1' < /dev/null`)).toBe("echo 'hi' && sleep 1");
    expect(shellCommand("bash -c npm test")).toBe("npm test");
  });

  it("lists only the agent's shell children, with totals over what each started", () => {
    const procs = [
      proc(100, 1, "claude"),
      proc(200, 100, "/bin/zsh -c eval 'npm run dev' < /dev/null", 3600, 0.5, 1024),
      proc(201, 200, "npm run dev", 3600, 1, 4096),
      proc(202, 201, "node vite", 3600, 2, 8192),
      proc(300, 100, "node /mcp/server.js"), // an MCP server: not a shell
      proc(400, 1, "/bin/zsh -c eval 'other'"), // someone else's shell
    ];
    expect(descendants(200, procs).map((p) => p.pid)).toEqual([201, 202]);
    const shells = shellsOf(100, procs, Date.parse("2026-12-07T12:00:00Z"));
    expect(shells).toHaveLength(1);
    expect(shells[0]).toMatchObject({ pid: 200, command: "npm run dev", runningSec: 3600, startedAt: "2026-12-07T11:00:00.000Z", cpu: 3.5, memMb: 13, processes: 3 });
    expect(shellsOf(999, procs)).toEqual([]);
  });

  it("tails a file from a line start", () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tail-")), "out");
    fs.writeFileSync(f, Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n") + "\n");
    const t = tailFile(f, 50);
    expect(t.text.startsWith("line ")).toBe(true);
    expect(t.text.trim().split("\n").pop()).toBe("line 199");
    expect(tailFile(f, 1_000_000).text.split("\n")[0]).toBe("line 0");
    fs.rmSync(path.dirname(f), { recursive: true });
  });
});
