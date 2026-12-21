import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStartOptions } from "@agenters/core";
import { createDaemon, projectDirFor, type Daemon } from "../src/server.js";
import { VariantService } from "../src/variants.js";

// Every test here copies real project folders: slow when the whole suite runs at once (it flaked at 5s).
vi.setConfig({ testTimeout: 20_000 });

const auth = { authorization: "Bearer t", "content-type": "application/json" };
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }).trim();

function fakeChat() {
  const starts: ChatStartOptions[] = [];
  let emit: (ev: { type: string; ok?: boolean }) => void = () => {};
  const run: ChatRun = { sessionId: undefined, pid: undefined, send() {}, interrupt() {}, close() {}, on: (l) => ((emit = l as never), () => {}) };
  const adapter: AgentAdapter = { id: "fake", displayName: "Fake", chat: { available: () => ({ ok: true, command: "fake" }), start: (o) => (starts.push(o), run) } };
  return { adapter, starts, endTurn: () => emit({ type: "turn_end", ok: true }) };
}

describe("variants", { timeout: 20_000 }, () => { // real git clones: slow when the whole suite runs at once
  let daemon: Daemon;
  afterEach(() => daemon?.close());

  it("branches out into a clean copy, groups it under the project, converges back, and reopens for a continued chat", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "variants-")));
    const remote = path.join(tmp, "remote.git");
    g(tmp, "init", "--bare", "-q", remote);
    const project = path.join(tmp, "shop");
    fs.mkdirSync(project);
    g(project, "init", "-q");
    fs.writeFileSync(path.join(project, ".gitignore"), "node_modules/\n.env\n");
    fs.writeFileSync(path.join(project, "app.js"), "v1\n");
    g(project, "add", ".");
    g(project, "commit", "-qm", "init");
    g(project, "remote", "add", "origin", remote);
    g(project, "push", "-q", "origin", "main");
    fs.mkdirSync(path.join(project, "node_modules/dep"), { recursive: true });
    fs.writeFileSync(path.join(project, "node_modules/dep/index.js"), "dep\n");
    fs.writeFileSync(path.join(project, ".env"), "TOKEN=x\n");
    fs.writeFileSync(path.join(project, "app.js"), "v1 + my uncommitted work\n");
    fs.writeFileSync(path.join(project, "scratch.txt"), "untracked\n");

    const root = path.join(tmp, "variants-root");
    const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: false, timeoutSec: 2 }, variantsRoot: root };
    const store = new Store(":memory:");
    const f = fakeChat();
    daemon = createDaemon({ store, config, adapters: new Map([["fake", f.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0, connectionsTickMs: 0, patrolsTickMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    const call = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(base + p, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    // Up to 15s: copies are made in the background and are slow when the whole suite runs at once.
    const until = async <T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
      for (let i = 0; i < 600; i++) {
        const v = await get();
        if (ok(v)) return v;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("timed out");
    };

    expect((await call("POST", "/api/variants", { project, branch: "main" })).status).toBe(409); // exists
    expect((await call("POST", "/api/variants", { project, branch: "--evil" })).status).toBe(400);
    expect((await call("POST", "/api/variants", { project: tmp, branch: "x" })).status).toBe(400); // not a repo

    // Creating returns at once; the copy is made in the background.
    const started = (await call("POST", "/api/variants", { project, branch: "fix/login", withIgnored: true })).body;
    expect(started).toMatchObject({ status: "preparing", step: "copying", branch: "fix/login", project });
    const v = await until(async () => (await call("GET", `/api/variants/${started.id}`)).body, (x) => x.status === "active");
    expect(v).toMatchObject({ status: "active", branch: "fix/login", from: "main", project });
    expect(v.path.startsWith(root + "/shop-")).toBe(true);
    // Clean tree on the new branch; ignored files (deps, .env) came along when asked; the user's work stayed home.
    expect(fs.readFileSync(path.join(v.path, "app.js"), "utf8")).toBe("v1\n");
    expect(fs.existsSync(path.join(v.path, "scratch.txt"))).toBe(false);
    expect(fs.existsSync(path.join(v.path, "node_modules/dep/index.js"))).toBe(true);
    expect(fs.existsSync(path.join(v.path, ".env"))).toBe(true);
    expect(g(v.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("fix/login");
    expect(fs.readFileSync(path.join(project, "app.js"), "utf8")).toContain("uncommitted");
    expect(g(project, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    // By default ignored files are left out: only .git is copied and git writes the tracked files.
    const lean = (await call("POST", "/api/variants", { project, branch: "fix/lean" })).body;
    const leanReady = await until(async () => (await call("GET", `/api/variants/${lean.id}`)).body, (x) => x.status === "active");
    expect(fs.readFileSync(path.join(leanReady.path, "app.js"), "utf8")).toBe("v1\n");
    expect(fs.existsSync(path.join(leanReady.path, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(leanReady.path, ".env"))).toBe(false);
    expect(fs.existsSync(path.join(leanReady.path, "scratch.txt"))).toBe(false);
    expect(g(leanReady.path, "remote", "get-url", "origin")).toBe(remote);
    expect(g(leanReady.path, "status", "--porcelain")).toBe("");
    expect((await call("POST", `/api/variants/${lean.id}/discard`, {})).status).toBe(200);
    // Chats in the copy belong to the original project.
    expect(projectDirFor(path.join(v.path, "src"))).toBe(project);

    // The agent works: uncommitted changes block converge; commits converge back.
    fs.writeFileSync(path.join(v.path, "app.js"), "v2 fixed\n");
    expect((await call("POST", `/api/variants/${v.id}/converge`, {})).body.error).toMatch(/uncommitted/);
    g(v.path, "commit", "-qam", "Fix login");
    expect((await call("GET", `/api/variants/${v.id}`)).body.state).toEqual({ exists: true, dirty: [], ahead: 1 });
    const done = (await call("POST", `/api/variants/${v.id}/converge`, { push: true })).body;
    expect(done).toMatchObject({ status: "converged", pushedTo: "origin/fix/login" });
    expect(fs.existsSync(v.path)).toBe(false);
    expect(g(project, "log", "-1", "--format=%s", "fix/login")).toBe("Fix login");
    expect(g(remote, "log", "-1", "--format=%s", "fix/login")).toBe("Fix login");
    expect(fs.readFileSync(path.join(project, "app.js"), "utf8")).toContain("uncommitted"); // untouched
    expect(projectDirFor(v.path)).toBe(project); // old chats keep their project

    // Continue the variant's chat: it reopens in a new copy on the branch and resumes there.
    // (Converge released any idle run in the old copy, so this starts a new one rather than reaching it.)
    store.upsertHistorySession({ id: "fake:s2", agent: "fake", externalId: "s2", cwd: v.path, projectDir: project, startedAt: new Date().toISOString(), lastSeen: new Date().toISOString() });
    expect((await call("POST", "/api/chat", { sessionId: "fake:s2", text: "also add tests" })).status).toBe(200);
    const again = await until(async () => (await call("GET", `/api/variants/${v.id}`)).body, (x) => x.status === "active");
    expect(again).toMatchObject({ status: "active", branch: "fix/login" });
    expect(fs.existsSync(again.path)).toBe(true);
    expect(f.starts[0]).toMatchObject({ cwd: again.path, resumeSessionId: "s2" });
    expect(f.starts[0]!.prompt).toMatch(/^\[Agenters: this conversation continues in a fresh copy/);
    expect(f.starts[0]!.prompt).toContain("also add tests");
    expect(fs.readFileSync(path.join(again.path, "app.js"), "utf8")).toBe("v2 fixed\n");

    // Discarding work needs force; deletion only ever touches the variant's own folder.
    fs.writeFileSync(path.join(again.path, "app.js"), "v3\n");
    g(again.path, "commit", "-qam", "more");
    expect((await call("POST", `/api/variants/${v.id}/discard`, { force: true })).body.error).toMatch(/still working/);
    f.endTurn();
    expect((await call("POST", `/api/variants/${v.id}/discard`, {})).status).toBe(409);
    const disc = (await call("POST", `/api/variants/${v.id}/discard`, { force: true })).body;
    expect(disc.error ?? disc.status).toBe("discarded");
    expect(fs.existsSync(again.path)).toBe(false);
    expect(fs.existsSync(project)).toBe(true);
    // The idle chat that was in the discarded copy was released: a new message reopens the variant again.
    // The branch still exists in the project (it converged earlier), so it reopens once more.
    expect((await call("POST", "/api/chat", { sessionId: "fake:s2", text: "continue" })).status).toBe(200);
    expect(f.starts).toHaveLength(2);
    expect(fs.existsSync(f.starts[1]!.cwd)).toBe(true);
  });
});

describe("variants in the background", () => {
  let daemon: Daemon;
  afterEach(() => daemon?.close());

  function repo() {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "variants-bg-")));
    const project = path.join(tmp, "app");
    fs.mkdirSync(project);
    g(project, "init", "-q");
    fs.writeFileSync(path.join(project, "a.txt"), "1\n");
    g(project, "add", ".");
    g(project, "commit", "-qm", "init");
    return { tmp, project };
  }

  it("starts the first chat by itself once the copy is ready", async () => {
    const { tmp, project } = repo();
    const starts: ChatStartOptions[] = [];
    let emit: (ev: { type: string; sessionId?: string; cwd?: string }) => void = () => {};
    const run: ChatRun = { sessionId: undefined, pid: undefined, send() {}, interrupt() {}, close() {}, on: (l) => ((emit = l as never), () => {}) };
    const adapter: AgentAdapter = { id: "fake", displayName: "Fake", chat: { available: () => ({ ok: true, command: "fake" }), start: (o) => (starts.push(o), queueMicrotask(() => emit({ type: "started", sessionId: "s9", cwd: o.cwd })), run) } };
    const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: false, timeoutSec: 2 }, variantsRoot: path.join(tmp, "root") };
    daemon = createDaemon({ store: new Store(":memory:"), config, adapters: new Map([["fake", adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0, connectionsTickMs: 0, patrolsTickMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: auth, body: JSON.stringify(body) });

    expect((await post("/api/variants", { project, branch: "feat/x", chat: { text: "  " } })).status).toBe(400); // no message: nothing copied
    const r = await post("/api/variants", { project, branch: "feat/x", chat: { text: "Add a README" } });
    const v = await r.json();
    expect(v).toMatchObject({ status: "preparing", pendingChat: true });
    let done = v;
    for (let i = 0; i < 200 && !done.sessionId; i++) {
      await new Promise((res) => setTimeout(res, 25));
      done = await (await fetch(`${base}/api/variants/${v.id}`, { headers: auth })).json();
    }
    expect(done).toMatchObject({ status: "active", sessionId: "fake:s9" });
    expect(done.step).toBeUndefined();
    expect(done.pendingChat).toBeUndefined();
    expect(starts[0]).toMatchObject({ cwd: done.path, prompt: "Add a README" });
  });

  it("marks a copy that couldn't be made as failed, and one left by a stopped daemon too", async () => {
    const { tmp, project } = repo();
    const file = path.join(tmp, "not-a-folder");
    fs.writeFileSync(file, "");
    const svc = new VariantService(path.join(tmp, "variants.json"), () => path.join(file, "root"), () => {}, () => {});
    const { variant, ready } = await svc.begin({ project, branch: "feat/y" });
    expect(variant.status).toBe("preparing");
    await expect(ready).rejects.toThrow(/Couldn't make the variant/);
    expect(svc.get(variant.id)).toMatchObject({ status: "failed", step: "copying", error: expect.stringContaining("Couldn't make the variant") });
    expect((await svc.discard(variant.id, false)).status).toBe("discarded");

    // A daemon that stopped mid-copy leaves "preparing" behind; the next start marks it failed.
    const ok = new VariantService(path.join(tmp, "variants2.json"), () => path.join(tmp, "root2"), () => {}, () => {});
    const pending = await ok.begin({ project, branch: "feat/z" });
    await pending.ready;
    ok.patch(pending.variant.id, { status: "preparing" });
    ok.recover();
    expect(ok.get(pending.variant.id)).toMatchObject({ status: "failed", error: expect.stringContaining("stopped") });
    expect(fs.existsSync(pending.variant.path)).toBe(false);
  });
});

describe("variant start branch", () => {
  it("starts from a local branch, a branch only on the remote, or refuses a wrong one before copying", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "variants-from-")));
    const remote = path.join(tmp, "remote.git");
    g(tmp, "init", "--bare", "-q", remote);
    const project = path.join(tmp, "app");
    fs.mkdirSync(project);
    g(project, "init", "-q");
    fs.writeFileSync(path.join(project, "a.txt"), "main\n");
    g(project, "add", ".");
    g(project, "commit", "-qm", "init");
    g(project, "remote", "add", "origin", remote);
    g(project, "push", "-q", "origin", "main");
    // An unpushed local commit on main: starting from "main" means origin/main, without it.
    fs.writeFileSync(path.join(project, "local.txt"), "unpushed\n");
    g(project, "add", ".");
    g(project, "commit", "-qm", "unpushed");
    g(project, "stash", "list");
    fs.writeFileSync(path.join(project, "a.txt"), "stashed\n");
    g(project, "stash", "-q");
    g(project, "switch", "-q", "-c", "dev");
    fs.writeFileSync(path.join(project, "a.txt"), "dev\n");
    g(project, "commit", "-qam", "dev work");
    g(project, "switch", "-q", "main");
    // A teammate pushes "release"; this clone has never fetched it.
    const other = path.join(tmp, "other");
    g(tmp, "clone", "-q", remote, other);
    g(other, "switch", "-q", "-c", "release");
    fs.writeFileSync(path.join(other, "a.txt"), "release\n");
    g(other, "commit", "-qam", "release work");
    g(other, "push", "-q", "origin", "release");

    const svc = new VariantService(path.join(tmp, "variants.json"), () => path.join(tmp, "root"), () => {}, () => {});
    const read = (v: { path: string }) => fs.readFileSync(path.join(v.path, "a.txt"), "utf8");

    await expect(svc.begin({ project, branch: "x1", from: "nope" })).rejects.toThrow(/no branch "nope" in this project or on origin/);
    expect(svc.list()).toHaveLength(0); // nothing was copied or recorded
    await expect(svc.begin({ project, branch: "x1", from: "--upload-pack=evil" })).rejects.toThrow(/isn't a valid start branch/);

    const fromDev = await svc.create({ project, branch: "x1", from: "dev" });
    expect(read(fromDev)).toBe("dev\n");
    expect(fromDev.from).toBe("dev");

    const fromRelease = await svc.create({ project, branch: "x2", from: "release" });
    expect(read(fromRelease)).toBe("release\n");
    expect(fromRelease.from).toBe("origin/release");
    expect(g(fromRelease.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("x2");

    const fromMain = await svc.create({ project, branch: "x3", from: "main" });
    expect(fromMain.from).toBe("origin/main");
    expect(read(fromMain)).toBe("main\n");
    expect(fs.existsSync(path.join(fromMain.path, "local.txt"))).toBe(false); // the remote's main, not the local one
    expect(g(fromMain.path, "stash", "list")).toBe(""); // the copy's stashes are dropped
    expect(g(project, "stash", "list")).not.toBe(""); // the project's own stay

    const fromCurrent = await svc.create({ project, branch: "x4" });
    expect(fs.existsSync(path.join(fromCurrent.path, "local.txt"))).toBe(true); // empty: the project's current commit

    // Now fetched, "release" is listed alongside the local branches.
    g(project, "fetch", "-q", "origin");
    expect((await svc.branches(project)).branches).toEqual(expect.arrayContaining(["main", "dev", "release"]));
    expect((await svc.branches(project)).current).toBe("main");
  });
});
