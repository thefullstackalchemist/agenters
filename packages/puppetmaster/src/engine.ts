/**
 * The Puppetmaster engine: a run takes tickets (from any tracker: the caller fetches them), plans them (one ticket: as is; a group: through an analyst
 * agent), starts one agent per workstream in its own variant, and when an agent stops, checks its work and
 * pushes the branch. Headless: everything it touches (tracker, agents, variants, git) comes from the host, so
 * the same engine can run in the local daemon or elsewhere.
 */
import { PUPPET_MAX_TICKETS, type PuppetRun, type Ticket, type Workstream } from "@agenters/shared";
import { ANALYST_INSTRUCTIONS, analysisPrompt, implementPrompt, parsePlan, type PlannedWorkstream } from "./plan.js";

/** What a run is asked to do. */
export interface PuppetStart {
  /** Where the tickets came from ("linear"), for display. */
  source: string;
  tickets: Ticket[];
  project: string;
  agent: string;
  mode?: string;
  from?: string;
  push?: boolean;
}

export interface PuppetHost {
  /** Run a read-only analyst agent in the project and resolve with its answer. */
  analyze(opts: { project: string; agent: string; prompt: string; instructions: string; signal: AbortSignal }): Promise<string>;
  /** Whether a new branch of this name can be made in the project. */
  branchFree(project: string, branch: string): Promise<boolean>;
  /** Make a variant on a new `branch` and start an agent in it with `prompt`. Resolves once the variant is recorded. */
  startWorkstream(opts: { project: string; agent: string; mode?: string; from?: string; branch: string; prompt: string }): Promise<{ variantId: string }>;
  /** The variant's work so far: commits since it started, uncommitted files. */
  inspect(variantId: string): Promise<{ exists: boolean; ahead: number; dirty: string[] }>;
  /** Push the variant's branch; resolves with where it went ("origin/branch"). */
  push(variantId: string): Promise<string>;
  /** Stop the variant's agent (its work stays). */
  stop(variantId: string): void;
}

export interface RunStore {
  load(): PuppetRun[];
  save(runs: PuppetRun[]): void;
}

const now = () => new Date().toISOString();
const newId = () => globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const FINAL = new Set<Workstream["status"]>(["pushed", "done", "failed", "cancelled"]);

function slug(text: string, max: number): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "") || "work";
}

export class PuppetError extends Error {}

export class Puppetmaster {
  private runs: PuppetRun[];
  private aborts = new Map<string, AbortController>();
  private checking = new Set<string>();

  constructor(
    private host: PuppetHost,
    private store: RunStore,
    private onChange: (run: PuppetRun) => void = () => {},
    private log: (msg: string) => void = () => {},
  ) {
    this.runs = store.load();
  }

  list(): PuppetRun[] {
    return this.runs;
  }

  get(id: string): PuppetRun | undefined {
    return this.runs.find((r) => r.id === id);
  }

  private update(run: PuppetRun, fields: Partial<PuppetRun> = {}) {
    Object.assign(run, fields, { updatedAt: now() });
    this.store.save(this.runs);
    this.onChange(run);
  }

  private updateWs(run: PuppetRun, ws: Workstream, fields: Partial<Workstream>) {
    Object.assign(ws, fields);
    // Finished when no agent is still on it or waiting for you.
    if (run.status === "running" && run.workstreams.every((w) => FINAL.has(w.status))) run.status = run.workstreams.some((w) => w.status === "pushed" || w.status === "done") ? "done" : "failed";
    this.update(run);
  }

  /** Runs a stopped host left half way: analyses are lost; agents that were working may be continued by hand. */
  recover() {
    for (const r of this.runs) {
      let changed = false;
      if (r.status === "starting" || r.status === "analyzing") {
        Object.assign(r, { status: "failed", error: "Agenters stopped before the analysis finished. Start the run again." });
        changed = true;
      }
      for (const w of r.workstreams) {
        if (w.status === "starting" && !w.sessionId) Object.assign(w, { status: "failed", detail: "Agenters stopped before the agent started." });
        else if (w.status === "working" || w.status === "starting") Object.assign(w, { status: "needs-you", detail: "Agenters restarted while the agent was working. Open the chat to continue it." });
        else continue;
        changed = true;
      }
      if (changed) this.update(r);
    }
  }

  /** Check a request's tickets before fetching them (the count limit). */
  static checkCount(n: number) {
    if (!n) throw new PuppetError("Pick at least one ticket.");
    if (n > PUPPET_MAX_TICKETS) throw new PuppetError(`A run takes up to ${PUPPET_MAX_TICKETS} tickets; you picked ${n}. Split them into smaller groups.`);
  }

  /** Start a run. Returns at once; analysis and agents continue in the background. */
  start(req: PuppetStart): PuppetRun {
    const seen = new Set<string>();
    const tickets = req.tickets.filter((t) => !seen.has(t.identifier) && seen.add(t.identifier));
    Puppetmaster.checkCount(tickets.length);
    const run: PuppetRun = { id: newId(), source: req.source, createdAt: now(), updatedAt: now(), project: req.project, agent: req.agent, mode: req.mode, from: req.from || undefined, push: req.push !== false, tickets, status: "starting", workstreams: [] };
    this.runs.unshift(run);
    this.update(run);
    void this.plan(run).catch((e: Error) => this.update(run, { status: "failed", error: e.message }));
    return run;
  }

  private async plan(run: PuppetRun) {
    if (run.tickets.length === 1) {
      const t = run.tickets[0]!;
      return this.launch(run, [{ name: t.title, tickets: [t.identifier] }]);
    }
    const abort = new AbortController();
    this.aborts.set(run.id, abort);
    this.update(run, { status: "analyzing" });
    this.log(`puppetmaster ${run.id}: analyzing ${run.tickets.length} tickets`);
    let text: string;
    try {
      text = await this.host.analyze({ project: run.project, agent: run.agent, prompt: analysisPrompt(run.tickets), instructions: ANALYST_INSTRUCTIONS, signal: abort.signal });
    } finally {
      this.aborts.delete(run.id);
    }
    if (run.status === "cancelled") return;
    const plan = parsePlan(text, run.tickets);
    if (!plan) return this.update(run, { status: "failed", error: "The analysis didn't end with a plan Agenters could read.", analysisText: text });
    this.update(run, { analysis: plan.analysis, analysisText: text });
    return this.launch(run, plan.workstreams);
  }

  private async branchFor(run: PuppetRun, w: PlannedWorkstream): Promise<string> {
    const only = w.tickets.length === 1 ? run.tickets.find((t) => t.identifier === w.tickets[0]) : undefined;
    const base = only ? `pm/${slug(only.identifier, 20)}-${slug(only.title, 40)}` : `pm/${slug(w.name, 40)}-${run.id.slice(0, 4)}`;
    for (let n = 1; n < 20; n++) {
      const b = n === 1 ? base : `${base}-${n}`;
      if (await this.host.branchFree(run.project, b)) return b;
    }
    throw new PuppetError(`No free branch name near ${base}.`);
  }

  private async launch(run: PuppetRun, planned: PlannedWorkstream[]) {
    const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
    const workstreams: Workstream[] = [];
    for (const w of planned) workstreams.push({ id: newId(), name: w.name, tickets: w.tickets, notes: w.notes, branch: await this.branchFor(run, w), status: "starting" });
    if (run.status === "cancelled") return;
    this.update(run, { status: "running", workstreams });
    this.log(`puppetmaster ${run.id}: ${workstreams.length} workstream(s)`);
    for (const ws of workstreams) {
      const prompt = implementPrompt({
        tickets: ws.tickets.map((i) => byId.get(i)!),
        branch: ws.branch,
        notes: ws.notes,
        analysis: run.analysis,
        others: workstreams.filter((o) => o !== ws).map((o) => ({ name: o.name, tickets: o.tickets })),
        push: run.push,
      });
      try {
        const { variantId } = await this.host.startWorkstream({ project: run.project, agent: run.agent, mode: run.mode, from: run.from, branch: ws.branch, prompt });
        this.updateWs(run, ws, { variantId });
      } catch (e) {
        this.updateWs(run, ws, { status: "failed", detail: (e as Error).message });
      }
    }
  }

  private find(variantId: string): { run: PuppetRun; ws: Workstream } | undefined {
    for (const run of this.runs) {
      const ws = run.workstreams.find((w) => w.variantId === variantId);
      if (ws) return { run, ws };
    }
    return undefined;
  }

  /** The variant's agent started (its chat exists). */
  agentStarted(variantId: string, sessionId: string) {
    const f = this.find(variantId);
    if (f && f.ws.status !== "cancelled") this.updateWs(f.run, f.ws, { sessionId, status: "working", detail: undefined });
  }

  /** The variant's agent couldn't start. */
  agentFailed(variantId: string, error: string) {
    const f = this.find(variantId);
    if (f && f.ws.status !== "cancelled") this.updateWs(f.run, f.ws, { status: "failed", detail: error });
  }

  /** The variant's agent is busy again (you continued its chat). */
  agentWorking(variantId: string) {
    const f = this.find(variantId);
    if (f && f.ws.status !== "cancelled" && f.ws.status !== "working") this.updateWs(f.run, f.ws, { status: "working", detail: undefined });
  }

  /**
   * The variant's agent finished a turn or exited: check its work. Committed and clean: push (when the run
   * pushes). Otherwise it needs you. Runs again each time, so continuing the chat by hand works too.
   */
  async agentStopped(variantId: string): Promise<void> {
    const f = this.find(variantId);
    if (!f || f.ws.status === "cancelled" || this.checking.has(f.ws.id)) return;
    const { run, ws } = f;
    this.checking.add(ws.id);
    try {
      const st = await this.host.inspect(variantId);
      if (!st.exists) return this.updateWs(run, ws, { status: "failed", detail: "The variant's copy is gone." });
      if (st.dirty.length)
        return this.updateWs(run, ws, { status: "needs-you", commits: st.ahead, detail: `The agent left ${st.dirty.length} uncommitted file(s) (${st.dirty.slice(0, 3).join(", ")}${st.dirty.length > 3 ? "…" : ""}). Ask it to commit, or check what it's asking.` });
      if (!st.ahead) return this.updateWs(run, ws, { status: "needs-you", commits: 0, detail: "The agent stopped without committing anything. Open the chat to see why." });
      if (!run.push) return this.updateWs(run, ws, { status: "done", commits: st.ahead, detail: undefined });
      try {
        const pushedTo = await this.host.push(variantId);
        this.log(`puppetmaster ${run.id}: pushed ${pushedTo}`);
        this.updateWs(run, ws, { status: "pushed", commits: st.ahead, pushedTo, detail: undefined });
      } catch (e) {
        this.updateWs(run, ws, { status: "failed", commits: st.ahead, detail: `Push failed: ${(e as Error).message}` });
      }
    } catch (e) {
      this.updateWs(run, ws, { status: "failed", detail: (e as Error).message });
    } finally {
      this.checking.delete(ws.id);
    }
  }

  /** Check a workstream again (after you fixed something by hand). */
  async recheck(runId: string, wsId: string): Promise<PuppetRun> {
    const run = this.get(runId);
    const ws = run?.workstreams.find((w) => w.id === wsId);
    if (!run || !ws?.variantId) throw new PuppetError("No such workstream.");
    if (run.status === "done" || run.status === "failed") run.status = "running";
    await this.agentStopped(ws.variantId);
    return run;
  }

  /** Stop a run: the analysis, or every agent still working. Variants and their commits stay. */
  cancel(runId: string): PuppetRun {
    const run = this.get(runId);
    if (!run) throw new PuppetError("No such run.");
    this.aborts.get(run.id)?.abort();
    for (const w of run.workstreams)
      if (!FINAL.has(w.status)) {
        if (w.variantId) this.host.stop(w.variantId);
        w.status = "cancelled";
      }
    this.update(run, { status: "cancelled" });
    return run;
  }

  /** Forget a finished run (its variants and branches stay). */
  remove(runId: string) {
    const run = this.get(runId);
    if (!run) return;
    if (run.status === "starting" || run.status === "analyzing" || run.status === "running") throw new PuppetError("Stop the run first.");
    this.runs = this.runs.filter((r) => r !== run);
    this.store.save(this.runs);
  }
}
