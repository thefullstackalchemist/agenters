/**
 * Puppetmaster in the daemon: the engine (@agenters/puppetmaster) with this machine's agents, variants, git,
 * tests and trackers. Workers are ordinary variant chats, so they show in the chat list and you can step in
 * at any time; the analyst and the supervisor are read-only scout runs.
 */
import fs from "node:fs";
import { readJson, writeJson, type ChatStreamEvent, type VariantInfo } from "@agenters/core";
import { Puppetmaster, type PuppetHost } from "@agenters/puppetmaster";
import type { PuppetRun } from "@agenters/shared";
import type { DaemonContext } from "../context.js";
import { git } from "../githost/git.js";
import { trackers } from "../integrations/trackers.js";
import { sendToSession } from "./chat-send.js";
import { runTests } from "./test-runner.js";
import { beginVariantChat, firstChat } from "./variant-chat.js";

const THINK_TIMEOUT_MS = 20 * 60_000;
const DIFF_CHARS = 40_000;

type Ctx = Omit<DaemonContext, "assistant" | "puppetmaster">;

/** A read-only run (a scout run: no edits, no shell, nothing saved); resolves with its answer. */
function think(ctx: Ctx, o: { cwd: string; agent: string; prompt: string; instructions: string; signal: AbortSignal }): Promise<string> {
  const adapter = ctx.adapters.get(o.agent)?.chat?.startScout ? ctx.adapters.get(o.agent) : [...ctx.adapters.values()].find((a) => a.chat?.startScout);
  if (!adapter) return Promise.reject(new Error("No installed agent can run read-only (Claude Code can)."));
  const run = adapter.chat!.startScout!({ cwd: o.cwd, prompt: o.prompt, instructions: o.instructions, allowedTools: [] });
  return new Promise((resolve, reject) => {
    const texts = new Map<string, string>();
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      run.close();
      if (err) reject(err);
      else resolve([...texts.values()].join("\n\n"));
    };
    const timer = setTimeout(() => finish(new Error("It took over 20 minutes.")), THINK_TIMEOUT_MS);
    const off = run.on((ev: ChatStreamEvent) => {
      if (ev.type === "message" && ev.message.role === "assistant" && !ev.message.sidechain) {
        const t = ev.message.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
        if (t.trim()) texts.set(ev.message.id, t); // re-emitted as it grows: keep the latest
      }
      if (ev.type === "turn_end") finish(ev.ok ? undefined : new Error(ev.error || "It failed."));
      if (ev.type === "exit") finish(new Error("It stopped before answering."));
    });
    o.signal.addEventListener("abort", () => finish(new Error("Cancelled.")), { once: true });
  });
}

/** A browser link to open a pull request for `branch`, from the repository's remote URL. */
export function prLink(remoteUrl: string, branch: string): string | undefined {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  if (!m) return undefined;
  const [, host, repo] = m as unknown as [string, string, string];
  const b = encodeURIComponent(branch);
  if (/github/i.test(host)) return `https://${host}/${repo}/pull/new/${branch.split("/").map(encodeURIComponent).join("/")}`;
  if (/gitlab/i.test(host)) return `https://${host}/${repo}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${b}`;
  if (/bitbucket\.org$/i.test(host)) return `https://${host}/${repo}/pull-requests/new?source=${b}`;
  return undefined;
}

export function createPuppetmaster(ctx: Ctx, file: string): Puppetmaster {
  const variant = (id: string): VariantInfo => {
    const v = ctx.variants.get(id);
    if (!v) throw new Error("The variant is gone.");
    return v;
  };
  const session = (id: string) => {
    const sid = ctx.variants.get(id)?.sessionId;
    return sid ? ctx.store.getSession(sid) : undefined;
  };
  /** Workers keep their mode when a message has to restart their process. */
  const modes = new Map<string, string | undefined>();
  /** Release a worker's chat before its folder is converged or deleted (a busy one blocks it). */
  const release = (id: string) => {
    const s = session(id);
    if (!s) return;
    if (ctx.chats.status(s.id).busy) throw new Error("its worker is still working; stop it first");
    ctx.chats.release(s.id);
  };
  let engine: Puppetmaster;
  const host: PuppetHost = {
    think: (o) => think(ctx, o),
    branchFree: (project, branch) => git(project, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], 5000).then(() => false, () => true),
    async startWorkstream(o) {
      const chat = firstChat(ctx, { agent: o.agent, text: o.prompt, mode: o.mode });
      const v = await beginVariantChat(ctx, { project: o.project, branch: o.branch, from: o.from }, chat, (id, r) => ("sessionId" in r ? engine.agentStarted(id, r.sessionId) : engine.agentFailed(id, r.error)));
      modes.set(v.id, chat.mode);
      return { variantId: v.id };
    },
    async inspect(id) {
      const v = variant(id);
      const st = await ctx.variants.state(v);
      return { exists: st.exists, path: v.path, ahead: st.ahead, dirty: st.dirty };
    },
    async diff(id) {
      const v = variant(id);
      const stat = await git(v.path, ["diff", "--stat", v.baseSha], 15_000).catch(() => "");
      let patch = await git(v.path, ["diff", v.baseSha], 30_000).catch(() => "");
      if (patch.length > DIFF_CHARS) patch = `${patch.slice(0, DIFF_CHARS)}\n… (cut: ${Math.round(patch.length / 1000)}k characters in all)`;
      const files = (await git(v.path, ["diff", "--name-only", v.baseSha], 15_000).catch(() => "")).split("\n").filter(Boolean);
      return { stat, patch, files };
    },
    test: (id) => runTests(variant(id).path, ctx.keys.env()),
    lastMessage(id) {
      const s = session(id);
      const msgs = s ? ctx.adapters.get(s.agent)?.history?.readTranscript(s.external_id) : undefined;
      const last = msgs?.filter((m) => m.role === "assistant" && !m.sidechain && m.blocks.some((b) => b.type === "text")).pop();
      return last?.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    },
    async message(id, text) {
      const s = session(id);
      if (!s) throw new Error("its chat isn't known yet");
      await sendToSession(ctx, s, text, { mode: modes.get(id) });
    },
    async shareBranch(id) {
      const v = variant(id);
      await git(v.project, ["fetch", "--no-tags", "--quiet", v.path, `+refs/heads/${v.branch}:refs/heads/${v.branch}`], 60_000);
      return v.branch;
    },
    async close(id, o) {
      release(id);
      const done = await ctx.variants.converge(id, { push: o.push });
      const url = (await git(done.project, ["remote", "get-url", "origin"], 5000).catch(() => "")).trim();
      return { pushedTo: done.pushedTo, prUrl: done.pushedTo && url ? prLink(url, done.branch) : undefined };
    },
    async discard(id) {
      release(id);
      await ctx.variants.discard(id, true);
    },
    async updateTickets(source, tickets, comment) {
      const t = trackers(ctx.keys)[source];
      if (!t?.update) throw new Error(`${source} can't be updated`);
      await t.update(tickets, comment);
    },
    stop(id) {
      const s = session(id);
      if (s) ctx.chats.close(s.id);
    },
  };
  engine = new Puppetmaster(
    host,
    { load: () => (fs.existsSync(file) ? readJson<PuppetRun[]>(file, []) : []), save: (runs) => writeJson(file, runs.slice(0, 200)) },
    (run) => ctx.broadcast("puppetmaster", { run }),
    ctx.log,
  );
  engine.recover();

  // Workers are variant chats: follow them by their folder.
  ctx.chats.listen((rowId, ev) => {
    if (!rowId) return;
    const v = () => ctx.variants.forPath(ctx.store.getSession(rowId)?.cwd ?? undefined);
    if (ev.type === "turn_end" || ev.type === "exit") {
      const x = v();
      if (x) void engine.agentStopped(x.id);
    } else if (ev.type === "permission") {
      const x = v();
      if (x) engine.agentAsking(x.id, ev.summary ? `${ev.tool}: ${ev.summary}` : `use ${ev.tool}`);
    } else if (ev.type === "delta" || (ev.type === "message" && ev.message.role === "assistant")) {
      const x = v();
      if (x) engine.agentWorking(x.id);
    }
  });
  return engine;
}
