/**
 * The Puppetmaster engine: a supervised pipeline from tasks to closed work.
 *
 *   tasks → analyst → [plan gate] → workers × n ⇄ supervisor → [your review] → close
 *
 * It is code, not an AI. It calls AI at fixed points (the analyst once per group; the supervisor each time a
 * worker stops) and acts only on the few actions it allows back. Headless: everything it touches (agents,
 * variants, git, tests, trackers) comes from the host, so the same engine can run in the daemon or elsewhere.
 */
import { PUPPET_MAX_TICKETS, type PlanEdit, type PuppetActor, type PuppetRun, type TestResult, type Ticket, type Workstream } from "@agenters/shared";
import { ANALYST_INSTRUCTIONS, SUPERVISOR_INSTRUCTIONS, analysisPrompt, implementPrompt, parseDecision, parsePlan, supervisePrompt, type Decision, type PlannedWorkstream } from "./plan.js";

/** What a run is asked to do. */
export interface PuppetStart {
  /** Where the tickets came from ("linear"), for display and closing. */
  source: string;
  tickets: Ticket[];
  project: string;
  agent: string;
  mode?: string;
  from?: string;
  push?: boolean;
  /** Ask before starting workers on a group's plan (default: yes). */
  planGate?: boolean;
  /** May comment on the tickets and move them to review when closing (default: no). */
  updateTracker?: boolean;
}

export interface PuppetHost {
  /** A read-only agent run (analyst, supervisor) in `cwd`; resolves with its answer. */
  think(o: { cwd: string; agent: string; prompt: string; instructions: string; signal: AbortSignal }): Promise<string>;
  /** Whether a new branch of this name can be made in the project. */
  branchFree(project: string, branch: string): Promise<boolean>;
  /** Make a variant on a new `branch` (from `from`) and start a worker in it with `prompt`. Resolves once the variant is recorded. */
  startWorkstream(o: { project: string; agent: string; mode?: string; from?: string; branch: string; prompt: string }): Promise<{ variantId: string }>;
  /** The variant's work so far. */
  inspect(variantId: string): Promise<{ exists: boolean; path: string; ahead: number; dirty: string[] }>;
  /** The branch's changes since the variant started. */
  diff(variantId: string): Promise<{ stat: string; patch: string; files: string[] }>;
  /** Run the project's tests in the variant, when it can. */
  test(variantId: string): Promise<TestResult>;
  /** The worker's last message. */
  lastMessage(variantId: string): string | undefined;
  /** Send the worker a message (it continues its conversation). */
  message(variantId: string, text: string): Promise<void>;
  /** Make the variant's branch available to start other variants from; resolves with the ref to start from. */
  shareBranch(variantId: string): Promise<string>;
  /** Bring the work home: converge the variant (pushing when asked). */
  close(variantId: string, o: { push: boolean }): Promise<{ pushedTo?: string; prUrl?: string }>;
  /** Throw the variant away. */
  discard(variantId: string): Promise<void>;
  /** Comment on the tickets and move them to review in their tracker. */
  updateTickets?(source: string, tickets: Ticket[], comment: string): Promise<void>;
  /** Stop the worker (its work stays). */
  stop(variantId: string): void;
}

export interface RunStore {
  load(): PuppetRun[];
  save(runs: PuppetRun[]): void;
}

/** Messages the supervisor may send one worker, and times it may be asked, before it's your call. */
export const MAX_MESSAGES = 6;
export const MAX_SUPERVISIONS = 10;
const LOG_MAX = 400;

const now = () => new Date().toISOString();
const newId = () => globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 10);
/** Nothing more will happen on its own. */
const FINAL = new Set<Workstream["status"]>(["closed", "discarded", "failed", "cancelled"]);
/** The worker is past its work: nothing to supervise. */
const SETTLED = new Set<Workstream["status"]>(["closing", "closed", "discarded", "cancelled"]);

function slug(text: string, max: number): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "") || "work";
}

export class PuppetError extends Error {}

export class Puppetmaster {
  private runs: PuppetRun[];
  private aborts = new Map<string, AbortController>();
  private busy = new Set<string>();

  constructor(
    private host: PuppetHost,
    private store: RunStore,
    private onChange: (run: PuppetRun) => void = () => {},
    private log: (msg: string) => void = () => {},
  ) {
    this.runs = store.load().map((r) => ({ ...r, log: r.log ?? [], planGate: r.planGate ?? false, updateTracker: r.updateTracker ?? false, workstreams: r.workstreams.map((w) => ({ ...w, messages: w.messages ?? 0, supervisions: w.supervisions ?? 0 })) }));
  }

  list(): PuppetRun[] {
    return this.runs;
  }

  get(id: string): PuppetRun | undefined {
    return this.runs.find((r) => r.id === id);
  }

  // ---- bookkeeping

  private save(run: PuppetRun) {
    run.updatedAt = now();
    if (run.status === "running" && run.workstreams.length && run.workstreams.every((w) => FINAL.has(w.status)))
      run.status = run.workstreams.some((w) => w.status === "closed") ? "done" : "failed";
    this.store.save(this.runs);
    this.onChange(run);
  }

  private note(run: PuppetRun, actor: PuppetActor, text: string, ws?: Workstream) {
    run.log.push({ at: now(), actor, ws: ws?.id, text });
    if (run.log.length > LOG_MAX) run.log.splice(0, run.log.length - LOG_MAX);
  }

  private set(run: PuppetRun, ws: Workstream, fields: Partial<Workstream>) {
    Object.assign(ws, fields);
    this.save(run);
  }

  private wsOf(runId: string, wsId: string): { run: PuppetRun; ws: Workstream } {
    const run = this.get(runId);
    const ws = run?.workstreams.find((w) => w.id === wsId);
    if (!run || !ws) throw new PuppetError("No such workstream.");
    return { run, ws };
  }

  private byVariant(variantId: string): { run: PuppetRun; ws: Workstream } | undefined {
    for (const run of this.runs) {
      const ws = run.workstreams.find((w) => w.variantId === variantId);
      if (ws) return { run, ws };
    }
    return undefined;
  }

  /** Runs a stopped host left half way: analyses are lost; workers that were busy can be picked up again. */
  recover() {
    for (const r of this.runs) {
      let changed = false;
      if (r.status === "starting" || r.status === "analyzing") {
        Object.assign(r, { status: "failed", error: "Agenters stopped before the analysis finished. Assign the tickets again." });
        changed = true;
      }
      for (const w of r.workstreams) {
        if (w.status === "starting" && !w.sessionId) Object.assign(w, { status: "failed", activity: "Agenters stopped before the worker started." });
        else if (w.status === "working" || w.status === "starting" || w.status === "supervising")
          Object.assign(w, { status: "needs-you", question: { kind: "blocked", text: "Agenters restarted while this worker was busy. Supervise it again to pick up where it left off, or open its chat." } });
        else if (w.status === "closing") Object.assign(w, { status: "review", activity: "Closing was interrupted; approve again." });
        else continue;
        changed = true;
      }
      if (changed) this.save(r);
    }
  }

  // ---- starting and planning

  static checkCount(n: number) {
    if (!n) throw new PuppetError("Pick at least one ticket.");
    if (n > PUPPET_MAX_TICKETS) throw new PuppetError(`A run takes up to ${PUPPET_MAX_TICKETS} tickets; you picked ${n}. Split them into smaller groups.`);
  }

  /** Start a run. Returns at once; analysis and workers continue in the background. */
  start(req: PuppetStart): PuppetRun {
    const seen = new Set<string>();
    const tickets = req.tickets.filter((t) => !seen.has(t.identifier) && seen.add(t.identifier));
    Puppetmaster.checkCount(tickets.length);
    const run: PuppetRun = {
      id: newId(),
      source: req.source,
      createdAt: now(),
      updatedAt: now(),
      project: req.project,
      agent: req.agent,
      mode: req.mode,
      from: req.from || undefined,
      push: req.push !== false,
      planGate: tickets.length > 1 && req.planGate !== false,
      updateTracker: req.updateTracker === true,
      tickets,
      status: "starting",
      workstreams: [],
      log: [],
    };
    this.note(run, "you", `Assigned ${tickets.map((t) => t.identifier).join(", ")}.`);
    this.runs.unshift(run);
    this.save(run);
    void this.plan(run).catch((e: Error) => this.fail(run, e.message));
    return run;
  }

  private fail(run: PuppetRun, error: string) {
    run.status = "failed";
    run.error = error;
    this.note(run, "puppetmaster", error);
    this.save(run);
  }

  private async plan(run: PuppetRun, note?: string) {
    if (run.tickets.length === 1) {
      const t = run.tickets[0]!;
      await this.setPlan(run, [{ name: t.title, tickets: [t.identifier] }]);
      return this.launch(run);
    }
    const abort = new AbortController();
    this.aborts.set(run.id, abort);
    run.status = "analyzing";
    this.note(run, "analyst", note ? `Re-planning with your note: “${note}”` : `Reading ${run.tickets.length} tickets and the code.`);
    this.save(run);
    let text: string;
    try {
      const prompt = analysisPrompt(run.tickets) + (note ? `\n\nThe user looked at an earlier plan and asks: ${note}` : "");
      text = await this.host.think({ cwd: run.project, agent: run.agent, prompt, instructions: ANALYST_INSTRUCTIONS, signal: abort.signal });
    } finally {
      this.aborts.delete(run.id);
    }
    if ((run.status as PuppetRun["status"]) === "cancelled") return; // stopped while it thought
    const plan = parsePlan(text, run.tickets);
    run.analysisText = text;
    if (!plan) return this.fail(run, "The analysis didn't end with a plan Puppetmaster could read.");
    run.analysis = plan.analysis;
    this.note(run, "analyst", `Proposed ${plan.workstreams.length} workstream(s): ${plan.workstreams.map((w) => w.name).join(", ")}.`);
    await this.setPlan(run, plan.workstreams);
    if (run.planGate) {
      run.status = "awaiting-plan";
      this.note(run, "puppetmaster", "Waiting for you to approve the plan.");
      return this.save(run);
    }
    return this.launch(run);
  }

  private async branchFor(run: PuppetRun, w: PlannedWorkstream, taken: Set<string>): Promise<string> {
    const only = w.tickets.length === 1 ? run.tickets.find((t) => t.identifier === w.tickets[0]) : undefined;
    const base = only ? `pm/${slug(only.identifier, 20)}-${slug(only.title, 40)}` : `pm/${slug(w.name, 40)}-${run.id.slice(0, 4)}`;
    for (let n = 1; n < 20; n++) {
      const b = n === 1 ? base : `${base}-${n}`;
      if (!taken.has(b) && (await this.host.branchFree(run.project, b))) return b;
    }
    throw new PuppetError(`No free branch name near ${base}.`);
  }

  /** Turn planned workstreams into the run's workstreams (all waiting), with branches and "after" as ids. */
  private async setPlan(run: PuppetRun, planned: PlannedWorkstream[]) {
    const taken = new Set<string>();
    const out: Workstream[] = [];
    for (const w of planned) {
      const branch = await this.branchFor(run, w, taken);
      taken.add(branch);
      out.push({ id: newId(), name: w.name, tickets: w.tickets, notes: w.notes, branch, status: "waiting", messages: 0, supervisions: 0 });
    }
    planned.forEach((w, i) => {
      const after = (w.after ?? []).map((name) => out[planned.findIndex((p) => p.name === name)]?.id).filter((id): id is string => !!id && id !== out[i]!.id);
      if (after.length) out[i]!.after = after;
    });
    run.workstreams = out;
  }

  /** At the plan gate: start the workers, on the analyst's plan or your edited one. */
  async approvePlan(runId: string, edits?: PlanEdit[]): Promise<PuppetRun> {
    const run = this.get(runId);
    if (!run || run.status !== "awaiting-plan") throw new PuppetError("This run isn't waiting for a plan.");
    if (edits) {
      const ids = run.tickets.map((t) => t.identifier);
      const placed = edits.flatMap((e) => e.tickets);
      if (placed.length !== ids.length || ids.some((i) => !placed.includes(i))) throw new PuppetError("Every ticket must be in exactly one workstream.");
      const old = new Map(run.workstreams.map((w) => [w.name, w]));
      const groups = edits.filter((e) => e.tickets.length).map((e, i) => ({ name: e.name.trim() || `Workstream ${i + 1}`, tickets: e.tickets, after: e.after, notes: old.get(e.name)?.notes }));
      await this.setPlan(run, groups);
      this.note(run, "you", `Edited the plan: ${groups.map((g) => `${g.name} (${g.tickets.join(", ")})`).join("; ")}.`);
    }
    this.note(run, "you", "Approved the plan.");
    await this.launch(run);
    return run;
  }

  /** At the plan gate: ask the analyst again, with your note. */
  replan(runId: string, note: string): PuppetRun {
    const run = this.get(runId);
    if (!run || run.status !== "awaiting-plan") throw new PuppetError("This run isn't waiting for a plan.");
    if (!note.trim()) throw new PuppetError("Say what to change.");
    run.workstreams = [];
    void this.plan(run, note.trim()).catch((e: Error) => this.fail(run, e.message));
    return run;
  }

  private async launch(run: PuppetRun) {
    if (run.status === "cancelled") return;
    run.status = "running";
    this.save(run);
    for (const ws of run.workstreams) if (ws.status === "waiting" && !ws.after?.length) await this.startWs(run, ws);
    this.save(run);
  }

  private async startWs(run: PuppetRun, ws: Workstream, from?: string) {
    const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
    const prompt = implementPrompt({
      tickets: ws.tickets.map((i) => byId.get(i)!),
      branch: ws.branch,
      notes: ws.notes,
      analysis: run.analysis,
      others: run.workstreams.filter((o) => o !== ws && !FINAL.has(o.status)).map((o) => ({ name: o.name, tickets: o.tickets })),
      push: run.push,
      startsFrom: from,
    });
    this.note(run, "puppetmaster", `Started a worker on ${ws.branch}${from ? ` from ${from}` : ""}.`, ws);
    this.set(run, ws, { status: "starting", activity: from ? `Starting from ${from}` : "Making its variant", question: undefined });
    try {
      const { variantId } = await this.host.startWorkstream({ project: run.project, agent: run.agent, mode: run.mode, from: from ?? run.from, branch: ws.branch, prompt });
      this.set(run, ws, { variantId });
    } catch (e) {
      this.note(run, "puppetmaster", `Couldn't start: ${(e as Error).message}`, ws);
      this.set(run, ws, { status: "failed", activity: (e as Error).message });
    }
  }

  /** Workstreams waiting on others start once those are ready, from the first one's branch. */
  private async unblock(run: PuppetRun) {
    for (const ws of run.workstreams) {
      if (ws.status !== "waiting" || !ws.after?.length || run.status !== "running") continue;
      const pre = ws.after.map((id) => run.workstreams.find((w) => w.id === id)).filter((w): w is Workstream => !!w);
      const gone = pre.find((p) => p.status === "discarded" || p.status === "failed" || p.status === "cancelled");
      if (gone) {
        this.set(run, ws, { status: "needs-you", question: { kind: "blocked", text: `It was waiting for “${gone.name}”, which was ${gone.status}. Start it anyway from the usual start point, or discard it.` } });
        continue;
      }
      if (!pre.every((p) => p.status === "review" || p.status === "closed")) continue;
      try {
        const from = await this.host.shareBranch(pre[0]!.variantId!);
        await this.startWs(run, ws, from);
      } catch (e) {
        this.set(run, ws, { status: "needs-you", question: { kind: "blocked", text: `Couldn't start from “${pre[0]!.name}”: ${(e as Error).message}. Start it from the usual start point instead?` } });
      }
    }
  }

  // ---- following the workers

  /** The worker started (its chat exists). */
  agentStarted(variantId: string, sessionId: string) {
    const f = this.byVariant(variantId);
    if (f && !SETTLED.has(f.ws.status)) this.set(f.run, f.ws, { sessionId, status: "working", activity: "Working", question: undefined });
  }

  /** The worker couldn't start. */
  agentFailed(variantId: string, error: string) {
    const f = this.byVariant(variantId);
    if (!f || SETTLED.has(f.ws.status)) return;
    this.note(f.run, "puppetmaster", `The worker didn't start: ${error}`, f.ws);
    this.set(f.run, f.ws, { status: "failed", activity: error });
  }

  /** The worker is busy (again). */
  agentWorking(variantId: string) {
    const f = this.byVariant(variantId);
    if (!f || SETTLED.has(f.ws.status) || f.ws.status === "working" || f.ws.status === "supervising" || f.ws.status === "review") return;
    this.set(f.run, f.ws, { status: "working", activity: "Working", question: undefined });
  }

  /** The worker waits on a permission only you can give (in its chat). */
  agentAsking(variantId: string, what: string) {
    const f = this.byVariant(variantId);
    if (!f || SETTLED.has(f.ws.status)) return;
    this.set(f.run, f.ws, { status: "needs-you", question: { kind: "approval", text: `It wants to ${what}. Approve or deny it in its chat.` } });
  }

  /** The worker finished a turn or exited: supervise. */
  async agentStopped(variantId: string): Promise<void> {
    const f = this.byVariant(variantId);
    if (f) await this.supervise(f.run, f.ws);
  }

  private async supervise(run: PuppetRun, ws: Workstream) {
    if (SETTLED.has(ws.status) || ws.status === "waiting" || !ws.variantId || this.busy.has(ws.id) || run.status === "cancelled") return;
    this.busy.add(ws.id);
    try {
      const st = await this.host.inspect(ws.variantId);
      if (!st.exists) {
        this.note(run, "puppetmaster", "Its variant's copy is gone.", ws);
        return this.set(run, ws, { status: "failed", activity: "The variant's copy is gone." });
      }
      if (ws.supervisions >= MAX_SUPERVISIONS) {
        this.note(run, "puppetmaster", `Supervised ${ws.supervisions} times without finishing: over to you.`, ws);
        return this.set(run, ws, { status: "needs-you", commits: st.ahead, question: { kind: "budget", text: `The supervisor has looked at this ${ws.supervisions} times and it still isn't done. Reply to the worker, open its chat, or approve it as it is.` } });
      }
      this.set(run, ws, { status: "supervising", activity: "Supervisor is looking at the work", question: undefined, supervisions: ws.supervisions + 1 });
      const diff = st.ahead || st.dirty.length ? await this.host.diff(ws.variantId).catch(() => undefined) : undefined;
      let tests: TestResult | undefined;
      if (st.ahead > 0 && !st.dirty.length) {
        this.set(run, ws, { activity: "Running the tests" });
        tests = await this.host.test(ws.variantId).catch((e: Error) => ({ skipped: `couldn't run: ${e.message}` }));
        this.note(run, "puppetmaster", tests.skipped ? `Tests not run: ${tests.skipped}.` : `Tests ${tests.ok ? "passed" : "failed"} (${tests.command}).`, ws);
      }
      const files = diff?.files ?? ws.files ?? [];
      const overlaps = run.workstreams
        .filter((o) => o !== ws && !FINAL.has(o.status) && o.files?.length)
        .map((o) => ({ workstream: o.name, files: o.files!.filter((f) => files.includes(f)) }))
        .filter((o) => o.files.length);
      const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
      const prompt = supervisePrompt({
        tickets: ws.tickets.map((i) => byId.get(i)!),
        workstream: { name: ws.name, branch: ws.branch, notes: ws.notes },
        analysis: run.analysis?.summary,
        lastMessage: this.host.lastMessage(ws.variantId),
        commits: st.ahead,
        uncommitted: st.dirty,
        diffStat: diff?.stat,
        diff: diff?.patch,
        tests,
        overlaps,
        history: run.log.filter((e) => e.ws === ws.id).slice(-12).map((e) => `${e.actor}: ${e.text}`),
        messagesLeft: Math.max(0, MAX_MESSAGES - ws.messages),
      });
      this.set(run, ws, { activity: "Supervisor is deciding", commits: st.ahead, files, tests: tests ?? ws.tests });
      let decision: Decision | undefined;
      try {
        const answer = await this.host.think({ cwd: st.path, agent: run.agent, prompt, instructions: SUPERVISOR_INSTRUCTIONS, signal: new AbortController().signal });
        decision = parseDecision(answer);
      } catch (e) {
        this.note(run, "supervisor", `Failed: ${(e as Error).message}`, ws);
        return this.set(run, ws, { status: "needs-you", question: { kind: "error", text: `The supervisor couldn't look at this: ${(e as Error).message}. Supervise again, or reply to the worker yourself.` } });
      }
      if (ws.status !== "supervising") return; // you stepped in meanwhile (replied, discarded, …)
      if (!decision) {
        this.note(run, "supervisor", "Answered without a readable decision.", ws);
        return this.set(run, ws, { status: "needs-you", question: { kind: "error", text: "The supervisor's answer couldn't be read. Supervise again, or reply to the worker yourself." } });
      }
      await this.act(run, ws, decision, st);
    } catch (e) {
      this.note(run, "puppetmaster", (e as Error).message, ws);
      this.set(run, ws, { status: "needs-you", question: { kind: "error", text: (e as Error).message } });
    } finally {
      this.busy.delete(ws.id);
    }
  }

  private async act(run: PuppetRun, ws: Workstream, d: Decision, st: { ahead: number; dirty: string[] }) {
    // "Ready" is checked, not trusted: uncommitted work goes back; no commits at all is your call.
    if (d.action === "ready" && st.dirty.length)
      d = { action: "message", kind: "nudge", message: `Almost there: ${st.dirty.length} file(s) aren't committed (${st.dirty.slice(0, 5).join(", ")}). Commit everything that belongs to the tickets, and remove what doesn't.`, reason: "Ready, but with uncommitted files." };
    if (d.action === "ready" && !st.ahead) d = { action: "escalate", question: "The supervisor thinks this is done, but there are no commits. Is there nothing to change?", suggestions: ["It should change code: try again"], reason: d.reason };
    if (d.action === "message") {
      if (ws.messages >= MAX_MESSAGES) {
        this.note(run, "supervisor", `Wanted to message it again, but its message budget is spent.`, ws);
        return this.set(run, ws, { status: "needs-you", question: { kind: "budget", text: `The supervisor has sent ${ws.messages} messages already. This would be the next one: send it, change it, or take over.`, suggestions: [d.message] } });
      }
      const label = { nudge: "Nudged", answer: "Answered", send_back: "Sent back", coordinate: "Coordinated" }[d.kind];
      this.note(run, "supervisor", `${label}: ${d.reason || d.message.slice(0, 160)}`, ws);
      this.set(run, ws, { status: "working", messages: ws.messages + 1, activity: `${label} by the supervisor` });
      await this.host.message(ws.variantId!, d.message);
      return;
    }
    if (d.action === "escalate") {
      this.note(run, "supervisor", `Asked you: ${d.question}`, ws);
      return this.set(run, ws, { status: "needs-you", question: { kind: "question", text: d.question, suggestions: d.suggestions } });
    }
    this.note(run, "supervisor", `Ready for your review${d.reason ? `: ${d.reason}` : "."}`, ws);
    this.set(run, ws, { status: "review", summary: d.summary, activity: "Waiting for your review" });
    await this.unblock(run);
  }

  // ---- you

  /** Answer a worker (its question, or the supervisor's escalation); it continues. */
  async reply(runId: string, wsId: string, text: string): Promise<PuppetRun> {
    const { run, ws } = this.wsOf(runId, wsId);
    if (!text.trim()) throw new PuppetError("Write a reply.");
    if (!ws.variantId || SETTLED.has(ws.status)) throw new PuppetError("This workstream isn't running.");
    this.note(run, "you", `Replied: ${text.trim().slice(0, 200)}`, ws);
    this.set(run, ws, { status: "working", question: undefined, activity: "Working on your reply", supervisions: 0, messages: 0 });
    await this.host.message(ws.variantId, text.trim());
    return run;
  }

  /** Look at a worker again now, or start one that was blocked on another. */
  async superviseNow(runId: string, wsId: string): Promise<PuppetRun> {
    const { run, ws } = this.wsOf(runId, wsId);
    if (!ws.variantId) {
      if (run.status !== "running") throw new PuppetError("The run isn't running.");
      ws.after = undefined;
      this.note(run, "you", "Started it without waiting.", ws);
      await this.startWs(run, ws);
      return run;
    }
    if (run.status === "done" || run.status === "failed") run.status = "running";
    ws.supervisions = 0;
    this.note(run, "you", "Asked the supervisor to look again.", ws);
    await this.supervise(run, ws);
    return run;
  }

  /** Your review: send it back with a comment. */
  async sendBack(runId: string, wsId: string, comment: string): Promise<PuppetRun> {
    const { run, ws } = this.wsOf(runId, wsId);
    if (!comment.trim()) throw new PuppetError("Say what to change.");
    if (!ws.variantId || SETTLED.has(ws.status)) throw new PuppetError("This workstream isn't running.");
    this.note(run, "you", `Sent back: ${comment.trim().slice(0, 200)}`, ws);
    this.set(run, ws, { status: "working", question: undefined, activity: "Working on your review", supervisions: 0, messages: 0 });
    await this.host.message(ws.variantId, `Review from the user. Please address it, then commit:\n\n${comment.trim()}`);
    return run;
  }

  /** Your review: approve and close (converge, push, PR link, tickets). */
  async approve(runId: string, wsId: string): Promise<PuppetRun> {
    const { run, ws } = this.wsOf(runId, wsId);
    if (!ws.variantId || (ws.status !== "review" && ws.status !== "needs-you")) throw new PuppetError("This workstream isn't ready to close.");
    this.note(run, "you", "Approved.", ws);
    this.set(run, ws, { status: "closing", activity: run.push ? "Pushing and closing" : "Closing", question: undefined });
    try {
      const r = await this.host.close(ws.variantId, { push: run.push });
      this.note(run, "puppetmaster", `Closed${r.pushedTo ? `, pushed to ${r.pushedTo}` : ""}.`, ws);
      this.set(run, ws, { status: "closed", pushedTo: r.pushedTo, prUrl: r.prUrl, activity: r.pushedTo ? `Pushed to ${r.pushedTo}` : "Closed" });
    } catch (e) {
      this.note(run, "puppetmaster", `Couldn't close: ${(e as Error).message}`, ws);
      this.set(run, ws, { status: "review", activity: `Couldn't close: ${(e as Error).message}` });
      throw new PuppetError(`Couldn't close: ${(e as Error).message}`);
    }
    if (run.updateTracker && this.host.updateTickets) {
      const byId = new Map(run.tickets.map((t) => [t.identifier, t]));
      const comment = `Implemented by an agent through Agenters Puppetmaster on \`${ws.branch}\`${ws.prUrl ? ` (open a PR: ${ws.prUrl})` : ""}.\n\n${ws.summary ?? ""}`.trim();
      await this.host
        .updateTickets(run.source, ws.tickets.map((i) => byId.get(i)!), comment)
        .then(() => this.note(run, "puppetmaster", `Updated ${ws.tickets.join(", ")} in ${run.source}.`, ws))
        .catch((e: Error) => this.note(run, "puppetmaster", `Couldn't update the tickets: ${e.message}`, ws));
    }
    await this.unblock(run);
    this.save(run);
    return run;
  }

  /** Throw a workstream's work away. */
  async discard(runId: string, wsId: string): Promise<PuppetRun> {
    const { run, ws } = this.wsOf(runId, wsId);
    if (ws.status === "closed" || ws.status === "closing") throw new PuppetError("It's already closed.");
    if (ws.variantId) {
      this.host.stop(ws.variantId);
      await this.host.discard(ws.variantId).catch((e: Error) => this.note(run, "puppetmaster", `Couldn't delete its variant: ${e.message}`, ws));
    }
    this.note(run, "you", "Discarded it.", ws);
    this.set(run, ws, { status: "discarded", question: undefined, activity: "Discarded" });
    await this.unblock(run);
    return run;
  }

  /** Stop a run: the analysis, or every worker still going. Variants and their commits stay. */
  cancel(runId: string): PuppetRun {
    const run = this.get(runId);
    if (!run) throw new PuppetError("No such run.");
    this.aborts.get(run.id)?.abort();
    for (const w of run.workstreams)
      if (!FINAL.has(w.status) && w.status !== "closing") {
        if (w.variantId) this.host.stop(w.variantId);
        Object.assign(w, { status: "cancelled", question: undefined, activity: "Stopped" });
      }
    run.status = "cancelled";
    this.note(run, "you", "Stopped the run.");
    this.save(run);
    return run;
  }

  /** Forget a finished run (its variants and branches stay). */
  remove(runId: string) {
    const run = this.get(runId);
    if (!run) return;
    if (run.status === "starting" || run.status === "analyzing" || run.status === "running" || run.status === "awaiting-plan") throw new PuppetError("Stop the run first.");
    this.runs = this.runs.filter((r) => r !== run);
    this.store.save(this.runs);
  }
}
