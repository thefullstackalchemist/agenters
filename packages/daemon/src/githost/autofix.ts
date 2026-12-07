/**
 * Repo patrols: when a repo has an enabled auto-fix rule, new events on your own PRs (failed CI, trusted
 * comments and reviews, merge conflicts) are handed to a coding agent in a variant of the PR branch. The
 * agent may edit files there without asking; commands still need approval, and pushing is yours.
 *
 * Limits keep this from multiplying: one variant per PR branch (later events go to the same chat, which
 * already has the context) and at most MAX_RUNNING fixes at a time.
 */
import { eventBranch, type RemoteEvent } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { defaultChatAgent, sendToSession } from "../services/chat-send.js";
import { findClones, webHost } from "./git.js";
import { buildPrompt } from "./handoff.js";

const MAX_RUNNING = 2;
/** File tools the agent may use without asking inside the variant copy. Commands (Bash) still ask. */
export const AUTO_ALLOWED_TOOLS = ["Read", "Grep", "Glob", "Edit", "MultiEdit", "Write", "NotebookEdit", "TodoWrite"];

type Ctx = Pick<DaemonContext, "connections" | "variants" | "chats" | "store" | "adapters" | "live" | "drivenSessions">;

export class AutoFix {
  /** Variants with a fix in progress (their chat hasn't finished its turn). */
  private running = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private ctx: Ctx,
    private log: (msg: string) => void,
  ) {}

  /** New events from a check. Handled one at a time, so events for the same branch share a variant. */
  handle(events: RemoteEvent[]) {
    for (const e of events) this.queue = this.queue.then(() => this.run(e)).catch((err: Error) => this.log(`auto-fix ${e.id}: ${err.message}`));
    return this.queue;
  }

  /** Why this event won't be auto-fixed, or undefined when it will. */
  private skipReason(e: RemoteEvent): string | undefined {
    const rule = this.ctx.connections.patrolFor(e.connectionId, e.repo);
    if (!rule?.enabled || !rule.events.includes(e.type)) return "no rule"; // not shown: the repo isn't patrolled for this
    if (e.self) return "your own activity";
    if (!e.pr?.mine) return "not on your PR";
    if ((e.type === "pr.comment" || e.type === "pr.review") && !rule.authors.some((a) => a.toLowerCase() === (e.author ?? "").toLowerCase()))
      return `${e.author ?? "the author"} isn't a trusted commenter for this repo`;
    if (!eventBranch(e)) return "the PR has no branch";
    return undefined;
  }

  private async run(e: RemoteEvent) {
    const skip = this.skipReason(e);
    if (skip === "no rule") return;
    const note = (autoSkipped: string) => (this.ctx.connections.updateEvent(e.id, (x) => void (x.autoSkipped = autoSkipped)), this.log(`auto-fix skipped ${e.id}: ${autoSkipped}`));
    if (skip) return note(skip);
    const conn = this.ctx.connections.get(e.connectionId)!;
    const branch = eventBranch(e)!; // a failed pipeline: the branch it ran on

    // Your local clone: the one chosen before for this repo, else a project whose remote points at it.
    const remembered = this.ctx.connections.rememberedClone(conn.id, e.repo);
    const dirs = [...(remembered ? [remembered] : []), ...this.ctx.store.listProjects().map((p) => p.project_dir)];
    const [clone] = await findClones(dirs, webHost(conn.baseUrl), e.repo);
    if (!clone) return note(`no local clone of ${e.repo} found among your projects`);

    const { log, logError } = await this.ctx.connections.failureLog(e);
    const prompt = buildPrompt(e, { isolated: true, branch, remote: clone.remote, pushTo: branch, log, logError });

    // A variant already working on this branch: its chat has the context, so the event becomes a message there.
    const existing = this.ctx.variants.list(clone.path).find((v) => v.status === "active" && v.branch === branch);
    if (existing) {
      const session = this.sessionIn(existing.id, clone.path);
      if (session) {
        await sendToSession(this.ctx, session, prompt, { allowTools: AUTO_ALLOWED_TOOLS });
        this.ctx.connections.setHandoff(e.id, { at: new Date().toISOString(), cwd: existing.path, worktree: true, remote: clone.remote, pushTo: branch, variantId: existing.id, auto: true, sessionId: session.id });
        return this.log(`auto-fix ${e.id}: sent to the chat in variant ${existing.id}`);
      }
    }
    if (this.running.size >= MAX_RUNNING) return note(`${MAX_RUNNING} auto-fixes are already running; hand this one off by hand`);

    const agent = defaultChatAgent(this.ctx);
    if (!agent) return note("no installed agent can chat");
    let v = existing;
    if (!v) {
      try {
        v = await this.ctx.variants.create({ project: clone.path, branch, existing: true });
      } catch (err) {
        return note(`couldn't make a variant: ${(err as Error).message}`);
      }
    }
    const runKey = this.ctx.chats.send({ agent, text: prompt, cwd: v.path, allowTools: AUTO_ALLOWED_TOOLS });
    this.running.add(v.id);
    this.ctx.connections.setHandoff(e.id, { at: new Date().toISOString(), cwd: v.path, worktree: true, remote: clone.remote, pushTo: branch, variantId: v.id, auto: true });
    this.log(`auto-fix ${e.id}: started in variant ${v.id} (${branch})`);
    void this.follow(e.id, v.id, runKey);
  }

  /** The chat that works in a variant (any of its copies). */
  private sessionIn(variantId: string, project: string) {
    return this.ctx.store.listSessions({ projectDir: project }).find((s) => this.ctx.variants.forPath(s.cwd ?? undefined)?.id === variantId);
  }

  /** Record the chat once it has an id, and free the slot when its turn ends (or after an hour). */
  private async follow(eventId: string, variantId: string, runKey: string) {
    const deadline = Date.now() + 60 * 60_000;
    let recorded = false;
    while (Date.now() < deadline) {
      const sessionId = this.ctx.chats.sessionOf(runKey);
      if (sessionId && !recorded) {
        this.ctx.connections.updateEvent(eventId, (x) => x.handoff && (x.handoff.sessionId = sessionId));
        recorded = true;
      }
      const status = sessionId ? this.ctx.chats.status(sessionId) : undefined;
      if (status && !status.busy) break;
      if (sessionId && !status?.active) break;
      await new Promise((r) => setTimeout(r, 2000).unref());
    }
    this.running.delete(variantId);
  }

  /** In progress right now (for tests and status). */
  runningCount() {
    return this.running.size;
  }
}
