import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "@agenters/core";
import { Checkpoints } from "../src/checkpoints.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-cp-"));
  dirs.push(dir);
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  g("init", "-q");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  fs.writeFileSync(path.join(dir, "gone.txt"), "bye\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), "ignored.log\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  fs.writeFileSync(path.join(dir, "draft.txt"), "user's own untracked file\n"); // there before the turn: not a change
  return { dir, g, write: (f: string, s: string) => fs.writeFileSync(path.join(dir, f), s), read: (f: string) => fs.readFileSync(path.join(dir, f), "utf8") };
}

describe("checkpoints", () => {
  it("shows what changed since the turn started, without touching the user's index, and undoes it", async () => {
    const { dir, g, write, read } = repo();
    const cps = new Checkpoints(new Store(":memory:"));
    g("add", "a.txt"); // something staged by the user stays staged
    const statusBefore = g("status", "--porcelain");
    await cps.turnStarted("s1", path.join(dir));
    expect(g("status", "--porcelain")).toBe(statusBefore);
    expect(g("stash", "list")).toBe("");

    write("a.txt", "one\nTWO\nthree\n");
    write("new.txt", "fresh\n");
    write("ignored.log", "noise\n");
    fs.rmSync(path.join(dir, "gone.txt"));

    const c = await cps.changes("s1", "turn", dir);
    if (!c.available) throw new Error(c.message);
    const by = Object.fromEntries(c.files.map((f) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual(["a.txt", "gone.txt", "new.txt"]);
    expect(by["a.txt"]).toMatchObject({ status: "modified", add: 2, del: 1, before: "one\ntwo\n", after: "one\nTWO\nthree\n" });
    expect(by["new.txt"]).toMatchObject({ status: "added", before: "", after: "fresh\n" });
    expect(by["gone.txt"]).toMatchObject({ status: "deleted", before: "bye\n", after: "" });

    expect(await cps.undo("s1", "turn", dir, ["a.txt", "new.txt", "gone.txt", "../outside", "draft.txt"])).toEqual(["a.txt", "new.txt", "gone.txt"]);
    expect(read("a.txt")).toBe("one\ntwo\n");
    expect(read("gone.txt")).toBe("bye\n");
    expect(fs.existsSync(path.join(dir, "new.txt"))).toBe(false);
    expect(read("draft.txt")).toBe("user's own untracked file\n");
    expect(g("status", "--porcelain")).toBe(statusBefore);
  });

  it("compares the latest turn or the whole chat", async () => {
    const { dir, write } = repo();
    const cps = new Checkpoints(new Store(":memory:"));
    await cps.turnStarted("s1", dir);
    write("a.txt", "first turn\n");
    await new Promise((r) => setTimeout(r, 5));
    await cps.turnStarted("s1", dir);
    write("b.txt", "second turn\n");
    const turn = await cps.changes("s1", "turn", dir);
    const chat = await cps.changes("s1", "chat", dir);
    expect(turn.available && turn.files.map((f) => f.path)).toEqual(["b.txt"]);
    expect(chat.available && chat.files.map((f) => f.path)).toEqual(["a.txt", "b.txt"]);
    expect(chat.available && chat.turns).toBe(2);
  });

  it("says why when there is nothing to compare", async () => {
    const cps = new Checkpoints(new Store(":memory:"));
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-plain-"));
    dirs.push(plain);
    expect(await cps.changes("s1", "turn", plain)).toMatchObject({ available: false, reason: "not-git" });
    const { dir } = repo();
    expect(await cps.changes("s2", "turn", dir)).toMatchObject({ available: false, reason: "no-checkpoint" });
  });
});
