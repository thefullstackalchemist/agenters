import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Store, type AgentAdapter, type ChatRun, type ChatStartOptions, type ChatStreamEvent, type RemoteEvent, type SecretStore } from "@agenters/core";
import { ChatManager } from "../src/chats.js";
import { AutoFix, AUTO_ALLOWED_TOOLS } from "../src/githost/autofix.js";
import { ConnectionsService } from "../src/githost/service.js";
import { setVariantResolver } from "../src/services/projects.js";
import { VariantService } from "../src/variants.js";

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" }).trim();
const noSecrets: SecretStore = { kind: "file", get: () => undefined, set() {}, delete() {} };

/** A chat agent whose runs report a session right away and never finish their turn unless told to. */
function fakeAgent() {
  const starts: (ChatStartOptions & { emit: (ev: ChatStreamEvent) => void })[] = [];
  const sent: string[] = [];
  const adapter: AgentAdapter = {
    id: "fake",
    displayName: "Fake",
    chat: {
      available: () => ({ ok: true, command: "fake" }),
      start: (o) => {
        let emit: (ev: ChatStreamEvent) => void = () => {};
        const run: ChatRun = { sessionId: undefined, pid: undefined, send: (t) => void sent.push(t), interrupt() {}, close() {}, on: (l) => ((emit = l), () => {}) };
        const entry = { ...o, emit: (ev: ChatStreamEvent) => emit(ev) };
        starts.push(entry);
        setTimeout(() => entry.emit({ type: "started", sessionId: `s${starts.length}`, cwd: o.cwd } as ChatStreamEvent), 5);
        return run;
      },
    },
  };
  return { adapter, starts, sent };
}

describe("repo patrol auto-fix", () => {
  it("fixes trusted events on your PRs in one variant per branch, within limits", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "autofix-")));
    const remote = path.join(tmp, "remote.git");
    g(tmp, "init", "--bare", "-q", remote);
    const clone = path.join(tmp, "shop");
    fs.mkdirSync(clone);
    g(clone, "init", "-q");
    fs.writeFileSync(path.join(clone, "a.txt"), "1\n");
    g(clone, "add", ".");
    g(clone, "commit", "-qm", "init");
    // Looks like GitHub, talks to the local bare repo.
    g(clone, "remote", "add", "origin", "https://github.com/o/r.git");
    g(clone, "config", `url.${remote}.insteadOf`, "https://github.com/o/r.git");
    g(clone, "push", "-q", "origin", "main");
    for (const b of ["feat/a", "feat/b", "feat/c"]) g(clone, "push", "-q", "origin", `main:refs/heads/${b}`);

    fs.writeFileSync(path.join(tmp, "connections.json"), JSON.stringify([{ id: "c1", kind: "github", account: "me", accountId: "1", baseUrl: "https://api.github.com", repos: ["o/r"], createdAt: "", cursors: {}, localPaths: { "o/r": clone } }]));
    const connections = new ConnectionsService(path.join(tmp, "connections.json"), path.join(tmp, "events.json"), noSecrets, () => {}, () => {});
    const variants = new VariantService(path.join(tmp, "variants.json"), () => path.join(tmp, "variants"), () => {}, () => {});
    setVariantResolver((cwd) => variants.forPath(cwd)?.project);
    const store = new Store(":memory:");
    const agent = fakeAgent();
    const chats = new ChatManager(new Map([["fake", agent.adapter]]), store, () => {});
    const auto = new AutoFix({ connections, variants, chats, store, adapters: new Map([["fake", agent.adapter]]), live: { forSession: () => null } as never, drivenSessions: new Set() }, () => {});

    const ev = (id: string, over: Partial<RemoteEvent>): RemoteEvent => ({ id, connectionId: "c1", host: "github", repo: "o/r", type: "pr.comment", at: new Date().toISOString(), url: "https://github.com/o/r/pull/1", author: "alice", body: "Please rename foo.", pr: { number: 1, branch: "feat/a", base: "main", mine: true }, ...over });
    const events = [ev("e1", {}), ev("e2", { author: "mallory" }), ev("e3", { pr: { number: 2, branch: "feat/b", mine: false } })];
    fs.writeFileSync(path.join(tmp, "events.json"), JSON.stringify([...events, ev("e4", { type: "pr.conflict", author: undefined, body: "Conflicts with main" }), ev("e5", { pr: { number: 5, branch: "feat/b", mine: true } }), ev("e6", { pr: { number: 6, branch: "feat/c", mine: true } })]));

    // No rule yet: nothing happens.
    await auto.handle([events[0]!]);
    expect(agent.starts).toHaveLength(0);
    expect(connections.getEvent("e1")?.autoSkipped).toBeUndefined();

    connections.setPatrol("c1", "o/r", { enabled: true, events: ["pr.comment", "pr.conflict"], authors: ["Alice"] });
    await auto.handle(events);
    // Untrusted author and someone else's PR are skipped, with the reason on the event.
    expect(connections.getEvent("e2")?.autoSkipped).toMatch(/mallory isn't a trusted commenter/);
    expect(connections.getEvent("e3")?.autoSkipped).toBe("not on your PR");
    // The trusted comment on your PR: a variant of the PR branch, a chat with file edits pre-approved.
    expect(agent.starts).toHaveLength(1);
    const h = connections.getEvent("e1")!.handoff!;
    expect(h).toMatchObject({ auto: true, worktree: true, pushTo: "feat/a" });
    const v = variants.get(h.variantId!)!;
    expect(v).toMatchObject({ branch: "feat/a", project: clone, status: "active" });
    expect(g(v.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feat/a");
    expect(agent.starts[0]).toMatchObject({ cwd: v.path });
    expect(agent.starts[0]!.prompt).toContain("> Please rename foo.");
    expect(g(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main"); // your checkout untouched

    // A later conflict on the same branch goes to that chat as a message, not a new variant.
    await new Promise((r) => setTimeout(r, 30));
    expect(chats.find("fake:s1")?.allowTools).toEqual(new Set(AUTO_ALLOWED_TOOLS));
    agent.starts[0]!.emit({ type: "turn_end", ok: true }); // the first fix is done (a busy chat would queue it)
    await auto.handle([connections.getEvent("e4")!]);
    expect(agent.starts).toHaveLength(1);
    expect(agent.sent.at(-1)).toContain("merge conflicts with `main`");
    expect(connections.getEvent("e4")!.handoff).toMatchObject({ variantId: v.id, sessionId: "fake:s1" });
    expect(variants.list(clone).filter((x) => x.status === "active")).toHaveLength(1);

    // Two fixes running is the limit; the third waits for you.
    await auto.handle([connections.getEvent("e5")!, connections.getEvent("e6")!]);
    expect(agent.starts).toHaveLength(2);
    expect(auto.runningCount()).toBe(2);
    expect(connections.getEvent("e6")?.autoSkipped).toMatch(/2 auto-fixes are already running/);
    chats.closeAll();
  });
});
