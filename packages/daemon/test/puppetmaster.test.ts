import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store, type AgentAdapter, type AgentersConfig, type ChatRun, type ChatStartOptions, type ChatStreamEvent } from "@agenters/core";
import { createDaemon, type Daemon } from "../src/server.js";

vi.setConfig({ testTimeout: 30_000 });

const auth = { authorization: "Bearer t", "content-type": "application/json" };
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }).trim();

const ISSUES = [
  { id: "i1", identifier: "ENG-1", title: "Add login", description: "Login page", labels: { nodes: [] } },
  { id: "i2", identifier: "ENG-2", title: "Rate limit login", description: "Limit attempts", labels: { nodes: [] } },
  { id: "i3", identifier: "ENG-3", title: "Dark mode", description: "Theme", labels: { nodes: [] } },
];

/** An agent whose chats are driven by the test: each start gets a run the test can make "work" and stop. */
function fakeAgent() {
  const runs: { opts: ChatStartOptions; emit: (ev: ChatStreamEvent) => void }[] = [];
  let n = 0;
  const sent: string[] = [];
  const scouts: string[] = [];
  const run = (opts: ChatStartOptions & { instructions?: string }, scout: boolean): ChatRun => {
    const listeners = new Set<(ev: ChatStreamEvent) => void>();
    const emit = (ev: ChatStreamEvent) => listeners.forEach((l) => l(ev));
    if (!scout) runs.push({ opts, emit });
    const r: ChatRun = { sessionId: undefined, pid: undefined, send: (t) => void sent.push(t), interrupt() {}, close() {}, on: (l) => (listeners.add(l), () => listeners.delete(l)) };
    setTimeout(() => {
      if (scout) {
        const analyst = opts.instructions!.includes("analyst");
        scouts.push(analyst ? "analyst" : `supervisor@${opts.cwd}`);
        const answer = analyst
          ? { summary: "Login tickets clash.", dependencies: [{ ticket: "ENG-2", dependsOn: "ENG-1" }], conflicts: [], workstreams: [{ name: "Login", tickets: ["ENG-1", "ENG-2"] }, { name: "Theme", tickets: ["ENG-3"] }] }
          : { action: "ready", summary: "## Login\nAdded login.", reason: "covers both tickets" };
        emit({ type: "message", message: { id: "m1", role: "assistant", blocks: [{ type: "text", text: "```json\n" + JSON.stringify(answer) + "\n```" }] } });
        emit({ type: "turn_end", ok: true });
      } else emit({ type: "started", sessionId: `s${++n}`, cwd: opts.cwd });
    }, 5);
    return r;
  };
  const adapter: AgentAdapter = {
    id: "fake",
    displayName: "Fake",
    chat: { available: () => ({ ok: true, command: "fake" }), start: (o) => run(o, false), startScout: (o) => run({ cwd: o.cwd, prompt: o.prompt, instructions: o.instructions }, true) },
  };
  return { adapter, runs, sent, scouts };
}

describe("puppetmaster (daemon)", () => {
  let daemon: Daemon;
  afterEach(() => {
    daemon?.close();
    vi.unstubAllGlobals();
  });

  it("plans a group, waits at the gate, supervises workers, asks you, and closes what you approve (push, tracker)", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pm-")));
    const remote = path.join(tmp, "remote.git");
    g(tmp, "init", "--bare", "-q", remote);
    const project = path.join(tmp, "app");
    fs.mkdirSync(project);
    g(project, "init", "-q");
    fs.writeFileSync(path.join(project, "a.txt"), "v1\n");
    g(project, "add", ".");
    g(project, "commit", "-qm", "init");
    g(project, "remote", "add", "origin", remote);
    g(project, "push", "-q", "origin", "main");

    // Linear, answered locally; everything else (the daemon itself) goes through.
    const real = globalThis.fetch;
    const linearCalls: string[] = [];
    const linearWrites: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://api.linear.app")) return real(url, init);
      const body = JSON.parse(String(init?.body));
      linearCalls.push((init?.headers as Record<string, string>).authorization);
      if (body.query.includes("viewer")) return new Response(JSON.stringify({ data: { viewer: { id: "u", name: "Ana" } } }));
      if (body.query.includes("commentCreate")) return (linearWrites.push(`comment ${body.variables.input.issueId}`), new Response(JSON.stringify({ data: { commentCreate: { success: true } } })));
      if (body.query.includes("issueUpdate")) return (linearWrites.push(`move ${body.variables.id} ${body.variables.input.stateId}`), new Response(JSON.stringify({ data: { issueUpdate: { success: true } } })));
      if (body.query.includes("issue(id")) return new Response(JSON.stringify({ data: { issue: { team: { states: { nodes: [{ id: "st-prog", name: "In Progress", type: "started" }, { id: "st-rev", name: "In Review", type: "started" }] } } } } }));
      const ids: string[] = body.variables.ids;
      return new Response(JSON.stringify({ data: { issues: { nodes: ISSUES.filter((i) => ids.includes(i.id)) } } }));
    });

    const config: AgentersConfig = { version: 1, port: 0, token: "t", approvals: { enabled: false, timeoutSec: 2 }, variantsRoot: path.join(tmp, "variants") };
    const f = fakeAgent();
    daemon = createDaemon({ store: new Store(":memory:"), config, adapters: new Map([["fake", f.adapter]]), log: () => {}, syncHistory: false, usagePollMs: 0, connectionsTickMs: 0, patrolsTickMs: 0 });
    const base = `http://127.0.0.1:${await daemon.listen(0)}`;
    const call = async (method: string, p: string, body?: unknown) => {
      const r = await real(base + p, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const until = async <T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
      for (let i = 0; i < 800; i++) {
        const v = await get();
        if (ok(v)) return v;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("timed out");
    };

    expect((await call("POST", "/api/puppetmaster/runs", { source: "linear", ticketIds: ["i1"], project })).body.error).toMatch(/Linear API key/);
    expect((await call("PUT", "/api/linear/key", { key: "lin_api_test" })).body).toMatchObject({ connected: true, viewer: { name: "Ana" } });
    expect(linearCalls).toEqual(["lin_api_test"]);
    // The key is listed (no value), and another key is shared with agents.
    expect((await call("GET", "/api/keys")).body.keys).toMatchObject([{ id: "linear", name: "Linear", env: "LINEAR_API_KEY", shared: false, hint: "test" }]);
    expect(JSON.stringify((await call("GET", "/api/keys")).body)).not.toContain("lin_api_test");
    expect((await call("PUT", "/api/keys", { name: "Stripe", env: "STRIPE_KEY", shared: true, value: "sk_123" })).status).toBe(200);

    expect((await call("POST", "/api/puppetmaster/runs", { source: "linear", ticketIds: ["i1"], project: tmp })).status).toBe(400); // not a repo
    expect((await call("POST", "/api/puppetmaster/runs", { source: "jira", ticketIds: ["i1"], project })).body.error).toMatch(/Unknown ticket source/);
    expect((await call("POST", "/api/puppetmaster/runs", { source: "linear", ticketIds: [], project })).body.error).toMatch(/at least one/);
    const run = (await call("POST", "/api/puppetmaster/runs", { source: "linear", ticketIds: ["i1", "i2", "i3"], project, agent: "fake", updateTracker: true })).body;
    expect(run.tickets.map((t: { identifier: string }) => t.identifier)).toEqual(["ENG-1", "ENG-2", "ENG-3"]);
    const getRun = async () => (await call("GET", "/api/puppetmaster/runs")).body.runs[0];

    // The analyst plans; the gate waits for you.
    const planned = await until(getRun, (r) => r.status === "awaiting-plan");
    expect(planned.analysis.dependencies).toEqual([{ ticket: "ENG-2", dependsOn: "ENG-1" }]);
    expect(planned.workstreams.map((w: { tickets: string[] }) => w.tickets)).toEqual([["ENG-1", "ENG-2"], ["ENG-3"]]);
    expect(f.runs).toHaveLength(0);
    expect((await call("POST", `/api/puppetmaster/runs/${run.id}/plan/approve`, {})).status).toBe(200);

    await until(getRun, (r) => r.workstreams.every((w: { status: string }) => w.status === "working"));
    expect(f.runs).toHaveLength(2);
    expect(f.runs[0]!.opts.prompt).toContain("ENG-2: Rate limit login");
    expect(f.runs[0]!.opts.env).toEqual({ STRIPE_KEY: "sk_123" }); // shared keys reach the workers; the Linear key isn't shared

    // Worker 1 commits and stops: the supervisor (read-only, in its copy) calls it ready; it waits for your review.
    const [login, theme] = f.runs;
    fs.writeFileSync(path.join(login!.opts.cwd, "a.txt"), "login\n");
    g(login!.opts.cwd, "commit", "-qam", "ENG-1: login");
    login!.emit({ type: "turn_end", ok: true });
    // Worker 2 stops with nothing: "ready" without commits isn't trusted; it asks you.
    theme!.emit({ type: "turn_end", ok: true });
    const reviewed = await until(getRun, (r) => r.workstreams[0].status === "review" && r.workstreams[1].status === "needs-you");
    expect(f.scouts).toContain(`supervisor@${login!.opts.cwd}`);
    expect(reviewed.workstreams[0]).toMatchObject({ summary: "## Login\nAdded login.", commits: 1, files: ["a.txt"], tests: { skipped: "no test command found" } });
    expect(reviewed.workstreams[1].question.kind).toBe("question");

    // You answer worker 2; the reply reaches its chat.
    expect((await call("POST", `/api/puppetmaster/runs/${run.id}/workstreams/${reviewed.workstreams[1].id}/reply`, { text: "Use CSS variables" })).body.workstreams[1].status).toBe("working");
    expect(f.sent).toContain("Use CSS variables");

    // You approve worker 1: converged, pushed, tickets commented and moved to review.
    const closed = (await call("POST", `/api/puppetmaster/runs/${run.id}/workstreams/${reviewed.workstreams[0].id}/approve`)).body;
    const branch = closed.workstreams[0].branch;
    expect(closed.workstreams[0]).toMatchObject({ status: "closed", pushedTo: `origin/${branch}` });
    expect(g(remote, "log", "-1", "--format=%s", branch)).toBe("ENG-1: login");
    expect(g(project, "log", "-1", "--format=%s", branch)).toBe("ENG-1: login"); // converged home
    expect(linearWrites).toEqual(["comment i1", "move i1 st-rev", "comment i2", "move i2 st-rev"]);
    expect(closed.log.some((e: { actor: string; text: string }) => e.actor === "supervisor" && e.text.startsWith("Ready"))).toBe(true);

    // Discard worker 2: the run is done.
    const done = (await call("POST", `/api/puppetmaster/runs/${run.id}/workstreams/${closed.workstreams[1].id}/discard`)).body;
    expect(done.status).toBe("done");
  });
});
