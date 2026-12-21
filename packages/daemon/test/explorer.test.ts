import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkRef, cleanRel, gitBranches, gitCommit, gitLog, gitStatus, listDir, parseStatus, readFile, realRoot, resolveInside } from "../src/services/explorer.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agenters-ex-")));
  dirs.push(d);
  return d;
}

/** repo/ with app/ (the chat's folder, below the repo top), a commit, then work in progress. */
function repo() {
  const top = tmp();
  const g = (...args: string[]) => execFileSync("git", args, { cwd: top, encoding: "utf8" });
  const write = (f: string, s: string) => (fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }), fs.writeFileSync(path.join(top, f), s));
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  write(".gitignore", "*.log\nnode_modules/\n");
  write("app/src/a.ts", "export const a = 1;\n");
  write("app/old.txt", "old\n");
  write("app/bin.dat", "x\0y");
  write("other/z.txt", "outside the folder\n");
  g("add", "-A");
  g("commit", "-qm", "init\n\nthe body");
  return { top, app: path.join(top, "app"), g, write };
}

describe("explorer paths", () => {
  it("refuses paths that leave the folder, symlinks included", () => {
    const root = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "secret"), "s");
    fs.symlinkSync(outside, path.join(root, "out"));
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/x", "a\0b"]) expect(() => cleanRel(bad)).toThrow();
    expect(cleanRel("./a/b/")).toBe("a/b");
    expect(() => resolveInside(root, "out/secret")).toThrow(/outside/);
    expect(resolveInside(root, "new/file.txt")).toBe(path.join(root, "new/file.txt"));
  });

  it("only hands git refs that can't be options", () => {
    for (const ok of ["HEAD", "HEAD~2", "abc123^", "main", "origin/feat-x", "v1.2"]) expect(checkRef(ok)).toBe(ok);
    for (const bad of ["--output=/tmp/x", "-n", "a..b", "a b", ""]) expect(() => checkRef(bad)).toThrow();
  });
});

describe("explorer listing and files", () => {
  it("lists folders first, marks ignored entries, hides .git and links that leave", async () => {
    const { top, write } = repo();
    write("debug.log", "x");
    write("node_modules/p/index.js", "x");
    fs.symlinkSync(tmp(), path.join(top, "escape"));
    fs.symlinkSync(path.join(top, "app"), path.join(top, "app-link"));
    const { entries } = await listDir(top, "");
    expect(entries.map((e) => e.name)).toEqual(["app", "app-link", "node_modules", "other", ".gitignore", "debug.log"]);
    const by = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(by["node_modules"]!.ignored).toBe(true);
    expect(by["debug.log"]!.ignored).toBe(true);
    expect(by["app"]!.ignored).toBeUndefined();
    expect(by["app-link"]).toMatchObject({ kind: "dir", link: true });
  });

  it("reads a file now and at a commit; says when it's binary or not there", async () => {
    const { app, write } = repo();
    write("app/src/a.ts", "export const a = 2;\n");
    expect((await readFile(app, "src/a.ts")).content).toBe("export const a = 2;\n");
    expect((await readFile(app, "src/a.ts", "HEAD")).content).toBe("export const a = 1;\n");
    const bin = await readFile(app, "bin.dat");
    expect(bin.binary).toBe(true);
    expect(bin.content).toBeUndefined();
    expect(await readFile(app, "new.ts", "HEAD")).toMatchObject({ missing: true });
    expect(await readFile(app, "nope.ts")).toMatchObject({ missing: true });
  });
});

describe("explorer git", () => {
  it("reports status relative to the folder, renames included, and nothing outside it", async () => {
    const { app, g, write } = repo();
    write("app/src/a.ts", "changed\n");
    write("app/new.ts", "n\n");
    write("other/z.txt", "changed outside\n");
    g("mv", "app/old.txt", "app/renamed.txt");
    const s = await gitStatus(app);
    expect(s).toMatchObject({ repo: true, branch: "main", prefix: "app/" });
    expect(s.files).toEqual({ "src/a.ts": "M", "new.ts": "?", "renamed.txt": "R" });
    expect(s.renamedFrom).toEqual({ "renamed.txt": "old.txt" });
    expect((await gitStatus(tmp())).repo).toBe(false);
  });

  it("parses branch headers with upstreams and the conflict codes", () => {
    const s = parseStatus("## feat...origin/feat [ahead 2, behind 1]\0UU x.ts\0AA y.ts\0 D z.ts\0", "");
    expect(s).toMatchObject({ branch: "feat", upstream: "origin/feat", ahead: 2, behind: 1 });
    expect(s.files).toEqual({ "x.ts": "U", "y.ts": "U", "z.ts": "D" });
  });

  it("lists commits and a commit's files inside the folder", async () => {
    const { app, g, write } = repo();
    write("app/src/a.ts", "two\n");
    write("other/z.txt", "two\n");
    g("commit", "-qam", "second");
    const log = await gitLog(app);
    expect(log.map((c) => c.subject)).toEqual(["second", "init"]);
    expect(log[0]!.refs).toContain("HEAD -> main");
    const first = await gitCommit(app, log[1]!.sha);
    expect(first.body).toBe("the body");
    expect(first.files.map((f) => `${f.state} ${f.path}`).sort()).toEqual(["A bin.dat", "A old.txt", "A src/a.ts"]);
    expect((await gitCommit(app, log[0]!.short)).files).toEqual([{ path: "src/a.ts", state: "M" }]);
    expect((await gitLog(app, { file: "old.txt" })).length).toBe(1);
    expect((await gitBranches(app)).map((b) => [b.short, b.current])).toEqual([["main", true]]);
    await expect(gitCommit(app, "--help")).rejects.toThrow(/bad commit/);
  });

  it("works on a folder that isn't a repo", async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "f.txt"), "hi");
    expect((await listDir(realRoot(d), "")).entries.map((e) => e.name)).toEqual(["f.txt"]);
    expect(await gitLog(d)).toEqual([]);
    expect(await gitBranches(d)).toEqual([]);
  });
});
