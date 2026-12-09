import os from "node:os";
import { describe, expect, it } from "vitest";
import { platform } from "@agenters/core";
import { BangRuns, type BangRun } from "../src/services/bang.js";

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe.skipIf(process.platform === "win32")("! commands", () => {
  it("streams output, refuses the same command twice, and keeps the result until taken", async () => {
    const events: { run?: BangRun; output?: string }[] = [];
    const runs = new BangRuns((_t, d) => events.push(d as { run?: BangRun; output?: string }));
    const run = runs.start("s1", "echo one; sleep 0.3; echo two", os.tmpdir());
    expect(() => runs.start("s1", "echo one; sleep 0.3; echo two", os.tmpdir())).toThrow(/still running/);
    expect(() => runs.start("s2", "echo one; sleep 0.3; echo two", os.tmpdir())).not.toThrow(); // another chat may
    await until(() => events.some((e) => e.output?.includes("one")));
    expect(runs.list("s1")[0]!.result).toBeUndefined();
    await until(() => !!runs.list("s1")[0]?.result);
    expect(runs.list("s1")[0]).toMatchObject({ id: run.id, log: "one\ntwo\n", result: { stdout: "one\ntwo\n", code: 0 } });
    expect(runs.forget("s1", run.id)).toBe(true);
    expect(runs.list("s1")).toEqual([]);
  });

  it("Stop ends the command and what it started", async () => {
    const runs = new BangRuns(() => {});
    const run = runs.start("s1", "sleep 30 & echo child $!; wait", os.tmpdir());
    await until(() => /child \d+/.test(runs.list("s1")[0]!.log));
    const child = Number(/child (\d+)/.exec(runs.list("s1")[0]!.log)![1]);
    expect(platform.isProcessAlive(child)).toBe(true);
    expect(runs.stop("s1", run.id)).toBe(true);
    await until(() => !!runs.list("s1")[0]?.result);
    expect(runs.list("s1")[0]!.result).toMatchObject({ stopped: true });
    await until(() => !platform.isProcessAlive(child));
  });
});
