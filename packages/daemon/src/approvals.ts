import crypto from "node:crypto";
import type { AgentAsk, AgenterEvent, ApprovalDecision, AskReply } from "@agenters/core";

/** What an approval is about: a hook event, or a permission request from a chat Agenters drives. */
export type ApprovalSubject = Pick<AgenterEvent, "sessionId" | "agent" | "tool" | "summary"> & {
  /** True when an "allow" can be remembered for the rest of the chat (chats Agenters drives). */
  canRemember?: boolean;
  /** Answers, a plan approval or a form, rather than a yes/no. */
  ask?: AgentAsk;
};

/** How far an "allow" reaches: this request, this tool for the rest of the chat, or everything in the chat. */
export type ApprovalScope = "once" | "tool" | "all";
export interface ApprovalAnswer {
  decision: ApprovalDecision;
  message?: string;
  scope?: ApprovalScope;
  reply?: AskReply;
}

export interface PendingApproval {
  id: string;
  sessionId: string;
  agent: string;
  tool?: string;
  summary: string;
  createdAt: string;
  expiresAt: string;
  canRemember?: boolean;
  ask?: AgentAsk;
}

interface Entry extends PendingApproval {
  event: ApprovalSubject;
  resolve: (d: ApprovalAnswer | undefined) => void;
  timer: NodeJS.Timeout;
}

/** Holds PermissionRequest hooks open until the user answers in the desktop app, or the timeout passes. */
export class Approvals {
  private pending = new Map<string, Entry>();

  constructor(private onChange: (kind: "pending" | "resolved" | "expired", a: PendingApproval, decision?: ApprovalDecision) => void) {}

  list(): PendingApproval[] {
    return [...this.pending.values()].map(publicView);
  }

  wait(event: ApprovalSubject, timeoutSec: number, signal: AbortSignal): Promise<ApprovalAnswer | undefined> {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const now = Date.now();
      const entry: Entry = {
        id,
        sessionId: event.sessionId,
        agent: event.agent,
        tool: event.tool,
        summary: event.summary,
        canRemember: event.canRemember,
        ask: event.ask,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + timeoutSec * 1000).toISOString(),
        event,
        resolve,
        timer: setTimeout(() => this.finish(id, undefined, "expired"), timeoutSec * 1000),
      };
      this.pending.set(id, entry);
      signal.addEventListener("abort", () => this.finish(id, undefined, "expired"), { once: true });
      this.onChange("pending", publicView(entry));
    });
  }

  /**
   * Answer one request. An "allow" with scope "tool" or "all" on a chat Agenters drives also answers that
   * chat's other open requests it covers (Claude often asks for several tools in parallel).
   */
  decide(id: string, decision: ApprovalDecision, message?: string, scope: ApprovalScope = "once", reply?: AskReply): PendingApproval | undefined {
    const e = this.pending.get(id);
    if (!e) return undefined;
    this.finish(id, { decision, message, scope: e.ask ? "once" : scope, reply }, "resolved");
    if (decision === "allow" && scope !== "once" && e.canRemember && !e.ask)
      for (const other of [...this.pending.values()])
        if (other.sessionId === e.sessionId && other.canRemember && !other.ask && (scope === "all" || other.tool === e.tool)) this.finish(other.id, { decision, scope }, "resolved");
    return publicView(e);
  }

  /** Release everything (shutdown, or the last approver disconnected). Hooks fall back to Claude Code's prompt. */
  releaseAll(): void {
    for (const id of [...this.pending.keys()]) this.finish(id, undefined, "expired");
  }

  private finish(id: string, result: ApprovalAnswer | undefined, kind: "resolved" | "expired") {
    const e = this.pending.get(id);
    if (!e) return;
    this.pending.delete(id);
    clearTimeout(e.timer);
    e.resolve(result);
    this.onChange(kind, publicView(e), result?.decision);
  }
}

function publicView(e: PendingApproval): PendingApproval {
  const { id, sessionId, agent, tool, summary, createdAt, expiresAt, canRemember, ask } = e;
  return { id, sessionId, agent, tool, summary, createdAt, expiresAt, canRemember, ask };
}
