/**
 * Puppetmaster: runs coding agents on tickets from an issue tracker (Linear for now). One ticket goes straight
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

export type PuppetRunStatus = "fetching" | "analyzing" | "running" | "done" | "failed" | "cancelled";

/**
 * starting: its variant is being made · working: the agent is on it · needs-you: the agent stopped without
 * committed, clean work (it may be asking something) · pushed / done: finished (done: not pushed by request).
 */
export type WorkstreamStatus = "starting" | "working" | "needs-you" | "pushed" | "done" | "failed" | "cancelled";

export interface Workstream {
  id: string;
  name: string;
  /** Ticket identifiers, in the order to implement them. */
  tickets: string[];
  /** From the analysis: order, risks, what to watch for. */
  notes?: string;
  branch: string;
  status: WorkstreamStatus;
  variantId?: string;
  sessionId?: string;
  /** Why it needs you, or what failed. */
  detail?: string;
  commits?: number;
  pushedTo?: string;
}

export interface PuppetAnalysis {
  summary: string;
  dependencies: { ticket: string; dependsOn: string; note?: string }[];
  conflicts: { tickets: string[]; note: string }[];
}

export interface PuppetRun {
  id: string;
  source: "linear";
  createdAt: string;
  updatedAt: string;
  /** The project folder (a git repository) the agents work in. */
  project: string;
  agent: string;
  mode?: string;
  /** Where variants start (empty: the project's current commit). */
  from?: string;
  push: boolean;
  tickets: Ticket[];
  status: PuppetRunStatus;
  error?: string;
  analysis?: PuppetAnalysis;
  /** The analyst's whole answer, kept when it couldn't be read as a plan. */
  analysisText?: string;
  workstreams: Workstream[];
}

export interface PuppetRunRequest {
  ticketIds: string[];
  project: string;
  agent?: string;
  mode?: string;
  from?: string;
  push?: boolean;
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

/** The key Puppetmaster reads Linear with. */
export const LINEAR_KEY_ID = "linear";
