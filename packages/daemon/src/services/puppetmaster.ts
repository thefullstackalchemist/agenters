/**
 * Puppetmaster in the daemon: the engine (@agenters/puppetmaster) with this machine's agents, variants and git.
 * Workstream agents are ordinary variant chats, so they show in the chat list and you can step in at any time;
 * when one stops, the engine checks its work and pushes.
 */
import fs from "node:fs";
import { readJson, writeJson, type ChatStreamEvent, type VariantInfo } from "@agenters/core";
import { LinearClient, Puppetmaster, type PuppetHost } from "@agenters/puppetmaster";
import { LINEAR_KEY_ID, type PuppetRun } from "@agenters/shared";
import type { DaemonContext } from "../context.js";
import { git, protectedBranches, pushHead, pushRemote } from "../githost/git.js";
import { HttpError } from "../http.js";
import type { KeyVault } from "../keys.js";
import { beginVariantChat, firstChat } from "./variant-chat.js";

const ANALYSIS_TIMEOUT_MS = 20 * 60_000;

type Ctx = Pick<DaemonContext, "adapters" | "chats" | "variants" | "store" | "log" | "broadcast">;

export function linearClient(keys: KeyVault): LinearClient {
  const key = keys.value(LINEAR_KEY_ID);
  if (!key) throw new HttpError(400, "Add your Linear API key first.");
  return new LinearClient(key);
}

/** Run a read-only analyst (a scout run: no edits, no shell, nothing saved) and collect its answer. */
function analyze(ctx: Ctx, o: { project: string; agent: string; prompt: string; instructions: string; signal: AbortSignal }): Promise<string> {
  const adapter = ctx.adapters.get(o.agent)?.chat?.startScout ? ctx.adapters.get(o.agent) : [...ctx.adapters.values()].find((a) => a.chat?.startScout);
  if (!adapter) return Promise.reject(new Error("No installed agent can run a read-only analysis (Claude Code can)."));
  const run = adapter.chat!.startScout!({ cwd: o.project, prompt: o.prompt, instructions: o.instructions, allowedTools: [] });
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
    const timer = setTimeout(() => finish(new Error("The analysis took over 20 minutes.")), ANALYSIS_TIMEOUT_MS);
    const off = run.on((ev: ChatStreamEvent) => {
      if (ev.type === "message" && ev.message.role === "assistant" && !ev.message.sidechain) {
        const t = ev.message.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
        if (t.trim()) texts.set(ev.message.id, t); // re-emitted as it grows: keep the latest
      }
      if (ev.type === "turn_end") finish(ev.ok ? undefined : new Error(ev.error || "The analysis failed."));
      if (ev.type === "exit") finish(new Error("The analyst stopped before answering."));
    });
    o.signal.addEventListener("abort", () => finish(new Error("Cancelled.")), { once: true });
  });
}

export function createPuppetmaster(ctx: Ctx, keys: KeyVault, file: string): Puppetmaster {
  const variant = (id: string): VariantInfo => {
    const v = ctx.variants.get(id);
    if (!v) throw new Error("The variant is gone.");
    return v;
  };
  let engine: Puppetmaster;
  const host: PuppetHost = {
    tickets: (ids) => linearClient(keys).issuesByIds(ids),
    analyze: (o) => analyze(ctx, o),
    branchFree: (project, branch) => git(project, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], 5000).then(() => false, () => true),
    async startWorkstream(o) {
      const chat = firstChat(ctx, { agent: o.agent, text: o.prompt, mode: o.mode });
      const v = await beginVariantChat(ctx, { project: o.project, branch: o.branch, from: o.from }, chat, (id, r) => ("sessionId" in r ? engine.agentStarted(id, r.sessionId) : engine.agentFailed(id, r.error)));
      return { variantId: v.id };
    },
    inspect: async (id) => {
      const v = variant(id);
      const st = await ctx.variants.state(v);
      return { exists: st.exists, ahead: st.ahead, dirty: st.dirty };
    },
    async push(id) {
      const v = variant(id);
      const remote = (await pushRemote(v.path))?.name;
      if (!remote) throw new Error("the repository has no remote");
      if ((await protectedBranches(v.path, remote)).has(v.branch)) throw new Error(`Agenters never pushes to ${v.branch}`);
      await pushHead(v.path, remote, v.branch);
      return `${remote}/${v.branch}`;
    },
    stop(id) {
      const s = ctx.variants.get(id)?.sessionId;
      if (s) ctx.chats.close(s);
    },
  };
  engine = new Puppetmaster(
    host,
    { load: () => (fs.existsSync(file) ? readJson<PuppetRun[]>(file, []) : []), save: (runs) => writeJson(file, runs.slice(0, 200)) },
    (run) => ctx.broadcast("puppetmaster", { run }),
    ctx.log,
  );
  engine.recover();

  // Workstream agents are variant chats: follow them by their folder.
  ctx.chats.listen((rowId, ev) => {
    if (!rowId) return;
    const kind = ev.type === "turn_end" || ev.type === "exit" ? "stopped" : ev.type === "delta" || (ev.type === "message" && ev.message.role === "assistant") ? "working" : undefined;
    if (!kind) return;
    const v = ctx.variants.forPath(ctx.store.getSession(rowId)?.cwd ?? undefined);
    if (!v) return;
    if (kind === "stopped") void engine.agentStopped(v.id);
    else engine.agentWorking(v.id);
  });
  return engine;
}
