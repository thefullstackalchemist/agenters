/** A shell an agent has running (see core/src/shells.ts). */
export interface AgentShell {
  pid: number;
  /** The command the agent asked for (e.g. "npm run dev"). */
  command: string;
  startedAt: string;
  runningSec: number;
  /** Summed over the shell and everything it started. */
  cpu: number;
  memMb: number;
  processes: number;
  ports: number[];
  /** True when started in the background (its output goes to a file). */
  background: boolean;
  taskId?: string;
  /** The file it writes to, for tail. */
  output?: string;
  /** Its output file was deleted while it still runs (so there's nothing to tail). */
  outputGone?: boolean;
  /**
   * Started from this chat's project while the chat was going, then left running on its own (e.g. `npm run dev &`):
   * the shell that started it has exited, so it's no longer under the agent.
   */
  detached?: boolean;
}

/** The shells of one chat, for lists across chats. */
export interface ChatShells {
  session: { id: string; name: string | null; agent: string; project_dir: string | null };
  shells: AgentShell[];
}
