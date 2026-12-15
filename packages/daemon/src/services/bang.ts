/**
 * "!" commands typed in a chat: run in the chat's folder as jobs whose output streams to the chat, so a long
 * command (a build, a deploy) is visible while it runs, can be stopped, and isn't started twice by accident.
 * A finished run is kept until the chat has taken its output (to send with the next message).
 */
import crypto from "node:crypto";
import { platform, stopTree } from "@agenters/core";

export interface BangResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  stopped?: boolean;
}

export interface BangRun {
  id: string;
  sessionId: string;
  command: string;
  startedAt: string;
  /** stdout and stderr as they arrived (the last LOG_CHARS). */
  log: string;
  result?: BangResult;
  endedAt?: string;
}

/** Long commands are allowed (deploys); this only stops one that was forgotten. */
const MAX_RUN_MS = 60 * 60_000;
const LOG_CHARS = 64_000;
/** A finished run nobody took is forgotten after this. */
const KEEP_DONE_MS = 30 * 60_000;

export class BangRuns {
  private runs = new Map<string, BangRun & { pid?: number; stopped?: boolean; overtime?: boolean }>();

  constructor(private broadcast: (type: string, data: unknown) => void) {}

  /** Start a command. Throws if the same command is still running in this chat. */
  start(sessionId: string, command: string, cwd: string): BangRun {
    this.prune();
    const same = [...this.runs.values()].find((r) => r.sessionId === sessionId && !r.result && r.command === command);
    if (same) throw new Error(`"${command}" is still running in this chat. Stop it or wait for it to finish.`);
    const run: BangRun & { pid?: number; stopped?: boolean; overtime?: boolean } = { id: crypto.randomUUID(), sessionId, command, startedAt: new Date().toISOString(), log: "" };
    this.runs.set(run.id, run);
    this.broadcast("bang", { sessionId, run: view(run) });
    // The hour is up: stopped, but not by you (reported as timed out).
    const timer = setTimeout(() => {
      if (run.result || !run.pid) return;
      run.overtime = true;
      stopTree(run.pid);
    }, MAX_RUN_MS);
    void platform
      .runShellCommand(command, cwd, {
        timeoutMs: MAX_RUN_MS + 60_000,
        onStart: (pid) => (run.pid = pid),
        onOutput: (_stream, text) => {
          run.log = (run.log + text).slice(-LOG_CHARS);
          this.broadcast("bang", { sessionId, id: run.id, output: text });
        },
      })
      .then((r) => {
        clearTimeout(timer);
        run.result = { ...r, timedOut: r.timedOut || !!run.overtime, stopped: run.stopped || undefined };
        run.endedAt = new Date().toISOString();
        this.broadcast("bang", { sessionId, run: view(run) });
      });
    return view(run);
  }

  /** Stop a running command and everything it started. */
  stop(sessionId: string, id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.sessionId !== sessionId || run.result || !run.pid) return false;
    run.stopped = true;
    stopTree(run.pid);
    return true;
  }

  /** This chat's runs: still running, or finished and not yet taken. */
  list(sessionId: string): BangRun[] {
    this.prune();
    return [...this.runs.values()].filter((r) => r.sessionId === sessionId).map(view);
  }

  /** The chat took a finished run's output: forget it. */
  forget(sessionId: string, id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.sessionId !== sessionId || !run.result) return false;
    return this.runs.delete(id);
  }

  private prune() {
    const cutoff = Date.now() - KEEP_DONE_MS;
    for (const [id, r] of this.runs) if (r.endedAt && Date.parse(r.endedAt) < cutoff) this.runs.delete(id);
  }
}

const view = ({ id, sessionId, command, startedAt, log, result, endedAt }: BangRun): BangRun => ({ id, sessionId, command, startedAt, log, result, endedAt });
