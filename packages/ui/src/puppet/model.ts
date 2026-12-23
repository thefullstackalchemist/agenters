/** Puppetmaster's runs as the UI shows them: what needs you, the pipeline, the board. Pure. */
import type { PlanEdit, PuppetRun, Workstream } from "@agenters/shared";

export type Attention = { run: PuppetRun; ws?: Workstream; kind: "plan" | "question" | "review"; text: string };

/** Everything waiting on you, most urgent first: plans to approve, questions, then reviews. */
export function attentionOf(runs: PuppetRun[]): Attention[] {
  const out: Attention[] = [];
  for (const run of runs) {
    if (run.status === "awaiting-plan") out.push({ run, kind: "plan", text: `Approve the plan for ${run.tickets.length} tickets` });
    if (run.status !== "running") continue;
    for (const ws of run.workstreams) {
      if (ws.status === "needs-you") out.push({ run, ws, kind: "question", text: ws.question?.text ?? "Needs you" });
      if (ws.status === "review") out.push({ run, ws, kind: "review", text: `Review ${ws.name}` });
    }
  }
  const rank = { plan: 0, question: 1, review: 2 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind]);
}

export type StepState = "done" | "active" | "attention" | "pending" | "skipped" | "error";
export interface Step {
  key: "tasks" | "analyst" | "plan" | "workers" | "review" | "closed";
  label: string;
  sub: string;
  state: StepState;
}

const count = (ws: Workstream[], ...s: Workstream["status"][]) => ws.filter((w) => s.includes(w.status)).length;

/** The run as a pipeline: tasks → analyst → plan → workers → review → closed. */
export function stepsOf(run: PuppetRun): Step[] {
  const ws = run.workstreams;
  const single = run.tickets.length === 1;
  const launched = ws.some((w) => w.variantId || w.status !== "waiting");
  const failedEarly = run.status === "failed" && !launched;
  const busy = count(ws, "starting", "working", "supervising");
  const asking = count(ws, "needs-you");
  const review = count(ws, "review", "closing");
  const closed = count(ws, "closed");
  const over = count(ws, "closed", "discarded", "failed", "cancelled");
  const live = run.status === "running";
  return [
    { key: "tasks", label: "Tasks", sub: `${run.tickets.length} ticket${run.tickets.length === 1 ? "" : "s"}`, state: "done" },
    {
      key: "analyst",
      label: "Analyst",
      sub: single ? "not needed" : run.status === "analyzing" ? "reading the code" : run.analysis ? `${ws.length} workstream${ws.length === 1 ? "" : "s"}` : failedEarly ? "failed" : "",
      state: single ? "skipped" : run.status === "analyzing" ? "active" : run.analysis ? "done" : failedEarly ? "error" : "pending",
    },
    {
      key: "plan",
      label: "Plan",
      sub: single || !run.planGate ? "automatic" : run.status === "awaiting-plan" ? "waiting for you" : launched ? "approved" : "",
      state: run.status === "awaiting-plan" ? "attention" : launched ? "done" : single || !run.planGate ? "skipped" : "pending",
    },
    {
      key: "workers",
      label: "Workers",
      sub: !launched ? "" : asking ? `${asking} need${asking === 1 ? "s" : ""} you` : busy ? `${busy} of ${ws.length} working` : `${ws.length} done working`,
      state: !launched ? "pending" : live && asking ? "attention" : live && busy ? "active" : "done",
    },
    {
      key: "review",
      label: "Review",
      sub: review ? `${review} waiting for you` : closed ? "reviewed" : "",
      state: review && live ? "attention" : closed ? "done" : "pending",
    },
    {
      key: "closed",
      label: "Closed",
      sub: ws.length ? `${closed} of ${ws.length}` : "",
      state: run.status === "done" ? "done" : run.status === "cancelled" || (run.status === "failed" && launched) ? "error" : over ? "active" : "pending",
    },
  ];
}

export const COLUMNS: { key: string; label: string; statuses: Workstream["status"][] }[] = [
  { key: "waiting", label: "Waiting", statuses: ["waiting", "starting"] },
  { key: "working", label: "Working", statuses: ["working", "supervising"] },
  { key: "needs", label: "Needs you", statuses: ["needs-you"] },
  { key: "review", label: "Review", statuses: ["review", "closing"] },
  { key: "done", label: "Done", statuses: ["closed", "discarded", "failed", "cancelled"] },
];

export const WS_LABEL: Record<Workstream["status"], string> = {
  waiting: "Waiting",
  starting: "Starting",
  working: "Working",
  supervising: "Supervising",
  "needs-you": "Needs you",
  review: "Review",
  closing: "Closing",
  closed: "Closed",
  discarded: "Discarded",
  failed: "Failed",
  cancelled: "Stopped",
};

export const RUN_LABEL: Record<PuppetRun["status"], string> = {
  starting: "Starting",
  analyzing: "Analyzing",
  "awaiting-plan": "Plan ready",
  running: "Running",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

/** The plan as you edit it: the run's workstreams, with "after" by name. */
export function planEdits(run: PuppetRun): PlanEdit[] {
  const name = new Map(run.workstreams.map((w) => [w.id, w.name]));
  return run.workstreams.map((w) => ({ name: w.name, tickets: [...w.tickets], after: w.after?.map((id) => name.get(id)!).filter(Boolean) }));
}

/** Move a ticket to another workstream (or a new one, at index === edits.length); empty workstreams go. */
export function moveTicket(edits: PlanEdit[], ticket: string, to: number): PlanEdit[] {
  const out = edits.map((e) => ({ ...e, tickets: e.tickets.filter((t) => t !== ticket) }));
  if (to >= out.length) out.push({ name: `Workstream ${out.length + 1}`, tickets: [ticket] });
  else out[to]!.tickets.push(ticket);
  const kept = out.filter((e) => e.tickets.length);
  const names = new Set(kept.map((e) => e.name));
  return kept.map((e) => ({ ...e, after: e.after?.filter((a) => names.has(a)) }));
}
