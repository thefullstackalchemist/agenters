import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eventBranch, Store, type AgentersConfig, type RemoteEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }).trim();
const auth = { authorization: "Bearer t", "content-type": "application/json" };

describe("which branch an event is about", () => {
  it("a failed pipeline: the branch it ran on; otherwise the PR's", () => {
    const pr = { number: 1, branch: "feat/x" };
    expect(eventBranch({ type: "ci.failed", ci: { name: "CI", branch: "main", result: "failure" }, pr })).toBe("main");
    expect(eventBranch({ type: "ci.failed", ci: { name: "CI", result: "failure" }, pr })).toBe("feat/x");
    expect(eventBranch({ type: "pr.comment", pr })).toBe("feat/x");
  });
});

describe("hand a fix to a chat you pick", () => {
  let daemon: Daemon;
  const home = process.env.AGENTERS_HOME;
  afterEach(() => {
    daemon?.close();
    if (home === undefined) delete process.env.AGENTERS_HOME;
    else process.env.AGENTERS_HOME = home;
  });

  it("lists your chats in the repo with their branches, warns about who's working, and writes the task for the picked chat", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "handoff-targets-")));
    process.env.AGENTERS_HOME = path.join(tmp, "home");
    fs.mkdirSync(path.join(tmp, "home", "data"), { recursive: true });
    const shop = path.join(tmp, "shop");
    fs.mkdirSync(shop);
    g(shop, "init", "-q");
    fs.writeFileSync(path.join(shop, "a.txt"), "1\n");
    g(shop, "add", ".");
    g(shop, "commit", "-qm", "init");
    g(shop, "remote", "add", "origin", "https://github.com/o/r.git");
    const other = path.join(tmp, "shop-x");
    g(shop, "worktree", "add", "-q", "-b", "feat/x", other);

    const ev: RemoteEvent = {
      id: "e1", connectionId: "c1", host: "github", repo: "o/r", type: "ci.failed", at: new Date().toISOString(), url: "https://github.com/o/r/actions/runs/1",
      ci: { name: "CI", branch: "main", result: "failure" }, pr: { number: 7, branch: "feat/x", mine: true },
    };
    fs.writeFileSync(path.join(tmp, "home", "connections.json"), JSON.stringify([{ id: "c1", kind: "github", account: "me", accountId: "1", baseUrl: "https://api.github.com", repos: ["o/r"], createdAt: "", cursors: {} }]));
    fs.writeFileSync(path.join(tmp, "home", "data", "remote-events.json"), JSON.stringify([ev]));

    const store = new Store(":memory:");
    const chat = (id: string, cwd: string, status: "running" | "idle") =>
      store.ingest({ agent: "claude-code", sessionId: `claude-code:${id}`, externalSessionId: id, ts: new Date().toISOString(), type: "prompt", summary: id, cwd, session: { kind: "session", status }, payload: {} }, { projectDir: shop });
    chat("busy", shop, "running");
    chat("feature", other, "idle");

    const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: false, timeoutSec: 2 } };
    daemon = createDaemon({ store, config, adapters: new Map(), log: () => {}, syncHistory: false, usagePollMs: 0, connectionsTickMs: 0, patrolsTickMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    const call = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(base + p, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };

    const t = (await call("GET", `/api/remote-events/e1/targets?folder=${encodeURIComponent(shop)}`)).body;
    expect(t.branch).toBe("main"); // where the pipeline ran, not the PR's branch
    expect(t.folder).toMatchObject({ branch: "main", working: [{ id: "claude-code:busy" }] });
    expect(Object.fromEntries(t.chats.map((c: { id: string; branch: string }) => [c.id, c.branch]))).toEqual({ "claude-code:busy": "main", "claude-code:feature": "feat/x" });

    const prep = await call("POST", "/api/remote-events/e1/prepare", { sessionId: "claude-code:feature" });
    expect(prep.status).toBe(200);
    expect(prep.body.cwd).toBe(other);
    expect(prep.body.prompt).toContain("failed on branch `main`");
    expect(prep.body.prompt).toContain("The work belongs on branch `main`; if that isn't the current branch, ask before switching");
    expect(prep.body.handoff).toMatchObject({ toChat: true, sessionId: "claude-code:feature", worktree: false });

    // A chat outside any clone of the repo is refused.
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(elsewhere);
    store.ingest({ agent: "claude-code", sessionId: "claude-code:x", externalSessionId: "x", ts: new Date().toISOString(), type: "prompt", summary: "x", cwd: elsewhere, session: { kind: "session", status: "idle" }, payload: {} });
    expect((await call("POST", "/api/remote-events/e1/prepare", { sessionId: "claude-code:x" })).status).toBe(400);
  });
});
