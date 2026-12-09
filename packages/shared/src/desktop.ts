/**
 * Messages between the desktop app's main process and its two small windows (the notch island and the
 * menu-bar panel). Both pages are built from the UI package; these types are the contract.
 */
import type { AgentBrand } from "./agent.js";
import type { SessionActivity } from "./activity.js";
import type { UsageLimit } from "./usage.js";

/** A session with an agent running right now. */
export interface RunningSession {
  id: string;
  name: string;
  project: string;
  agent: string;
  activity: SessionActivity;
}

export interface PendingApprovalView {
  id: string;
  sessionId: string;
  agent: string;
  /** "<chat> wants permission" */
  title: string;
  /** The command / file, e.g. "Bash: npm test". */
  detail: string;
  project: string;
  /** Set when it needs answers (a question, a plan): the island offers Answer, which opens the chat. */
  asks?: "questions" | "plan" | "form" | "url";
  /** The tool asking (e.g. "Bash"), for "Always allow Bash". */
  tool?: string;
  /** An allow can be remembered for the rest of the chat (chats Agenters runs). */
  canRemember?: boolean;
}

/** Allow just this once, this tool for the rest of the chat, or every tool for the rest of the chat. */
export type ApprovalScope = "once" | "tool" | "all";

export interface IslandToast {
  kind: "done" | "input" | "error" | "info";
  title: string;
  detail?: string;
  sessionId?: string;
}

/** Everything both windows show. Sent whenever it changes. */
export interface DesktopState {
  daemonUp: boolean;
  agents: AgentBrand[];
  sessions: RunningSession[];
  approvals: PendingApprovalView[];
  usage: { limits: UsageLimit[]; at?: string; error?: string };
}

/** window.island (preload-island). */
export interface IslandBridge {
  onState(cb: (s: DesktopState) => void): void;
  onToast(cb: (t: IslandToast) => void): void;
  setInteractive(on: boolean): void;
  decide(id: string, decision: "allow" | "deny", scope?: ApprovalScope): void;
  open(sessionId?: string): void;
}

/** window.panel (preload-panel). */
export interface PanelBridge {
  onState(cb: (s: DesktopState) => void): void;
  setHeight(h: number): void;
  open(sessionId?: string): void;
  newChat(): void;
  refreshUsage(): void;
  settings(): void;
  quit(): void;
}
