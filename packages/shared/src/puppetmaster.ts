/**
 * Puppetmaster: runs coding agents on tickets from any issue tracker (Linear is the first). One ticket goes straight
 * to an agent in its own variant; a group is first read by an analyst agent, which finds dependencies and
 * clashes and splits it into workstreams, each implemented in its own variant and pushed when done.
 */

/** The most tickets one run takes: the analyst reads them all at once. */
export const PUPPET_MAX_TICKETS = 15;

export interface TrackerTeam {
  id: string;
  key: string;
  name: string;
}

export interface TrackerProject {
  id: string;
  name: string;
  state?: string;
}

/** A workflow state ("Todo", "In Progress"); `type` is the tracker's category (backlog, unstarted, started, completed, canceled). */
export interface TrackerState {
  id: string;
  name: string;
  type: string;
  color?: string;
  position: number;
}

export interface Ticket {
  id: string;
  /** "ENG-123" */
  identifier: string;
  title: string;
  description?: string;
  url?: string;
  priority?: number;
  priorityLabel?: string;
  state?: { id: string; name: string; type: string; color?: string };
  labels: string[];
  project?: string;
  assignee?: string;
  /** The branch name the tracker suggests for this ticket. */
  branchName?: string;
  updatedAt?: string;
}

export interface TicketPage {
  tickets: Ticket[];
  /** Pass back as `after` for the next page. */
  next?: string;
}

/**
 * starting: tickets in, nothing decided · analyzing: the analyst is reading · awaiting-plan: waiting for you to
 * approve the split · running: workers on it (some may need you) · done: every workstream closed or dropped.
 */
export type PuppetRunStatus = "starting" | "analyzing" | "awaiting-plan" | "running" | "done" | "failed" | "cancelled";

/**
 * waiting: for another workstream (its `after`) · starting: variant being made · working: the agent is on it ·
 * supervising: the supervisor is looking at what it did · needs-you: a question or approval only you can give ·
 * review: done in the supervisor's eyes, waiting for your review · closing / closed: being / been converged ·
 * discarded: you threw it away.
 */
export type WorkstreamStatus = "waiting" | "starting" | "working" | "supervising" | "needs-you" | "review" | "closing" | "closed" | "discarded" | "failed" | "cancelled";

export interface TestResult {
  /** The command run, or why none was. */
  command?: string;
  ok?: boolean;
  /** Not run, and why (no test command, dependencies not installed). */
  skipped?: string;
  /** The end of the output. */
  output?: string;
  durationMs?: number;
}

export interface Workstream {
  id: string;
  name: string;
  /** Ticket identifiers, in the order to implement them. */
  tickets: string[];
  /** From the analysis: order, risks, what to watch for. */
  notes?: string;
  /** Workstreams (ids) that must be ready first; this one then starts from the first one's branch. */
  after?: string[];
  branch: string;
  status: WorkstreamStatus;
  variantId?: string;
  sessionId?: string;
  /** A short line on what's happening now ("Supervisor: asked it to commit"). */
  activity?: string;
  /** What only you can answer, with replies the supervisor suggests. */
  question?: { text: string; suggestions?: string[]; kind: "question" | "approval" | "budget" | "blocked" | "error" };
  /** The supervisor's summary when it's ready: what changed per ticket, risks; also the PR description. */
  summary?: string;
  tests?: TestResult;
  commits?: number;
  /** Files it changed (for spotting overlaps). */
  files?: string[];
  pushedTo?: string;
  prUrl?: string;
  /** Messages the supervisor sent it, and supervisor calls made (budgets). */
  messages: number;
  supervisions: number;
}

export interface PuppetAnalysis {
  summary: string;
  dependencies: { ticket: string; dependsOn: string; note?: string }[];
  conflicts: { tickets: string[]; note: string }[];
}

/** Who did something on a run's timeline. */
export type PuppetActor = "puppetmaster" | "analyst" | "supervisor" | "worker" | "you";

export interface PuppetEvent {
  at: string;
  actor: PuppetActor;
  /** The workstream it's about. */
  ws?: string;
  text: string;
}

export interface PuppetRun {
  id: string;
  /** Where the tickets came from ("linear"). */
  source: string;
  createdAt: string;
  updatedAt: string;
  /** The project folder (a git repository) the agents work in. */
  project: string;
  agent: string;
  mode?: string;
  /** Where variants start (empty: the project's current commit). */
  from?: string;
  push: boolean;
  /** Ask before starting workers on the analyst's plan. */
  planGate: boolean;
  /** Allowed to comment on the tickets and move them to review when closing. */
  updateTracker: boolean;
  tickets: Ticket[];
  status: PuppetRunStatus;
  error?: string;
  analysis?: PuppetAnalysis;
  /** The analyst's whole answer. */
  analysisText?: string;
  workstreams: Workstream[];
  log: PuppetEvent[];
}

/** Assign tickets to Puppetmaster: the source's ticket ids (the daemon fetches them fresh from the source). */
export interface PuppetRunRequest {
  source: string;
  ticketIds: string[];
  project: string;
  agent?: string;
  mode?: string;
  from?: string;
  push?: boolean;
  planGate?: boolean;
  updateTracker?: boolean;
}

/** A workstream as you edit it at the plan gate. */
export interface PlanEdit {
  name: string;
  tickets: string[];
  after?: string[];
}

/** A key kept by Agenters (the value is in the OS keychain, never in a file or sent to the UI). */
export interface KeyInfo {
  id: string;
  name: string;
  /** The environment variable agents get it as, when shared. */
  env?: string;
  /** Given to chats Agenters starts (as `env`). */
  shared: boolean;
  note?: string;
  /** The last 4 characters, to tell keys apart. */
  hint: string;
  createdAt: string;
  updatedAt: string;
}

/** The key the Linear integration reads with. */
export const LINEAR_KEY_ID = "linear";
