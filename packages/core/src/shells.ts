/**
 * The shells an agent has running: each a child of the agent's process that runs a shell command (Claude Code
 * runs every Bash call as `zsh -c '… eval '<command>' …'`). Background ones write their output to a file
 * (Claude: …/<session>/tasks/<task id>.output), which is what "tail" reads. Agenters only ever looks at, or
 * stops, processes under an agent it knows.
 */
import fs from "node:fs";
import * as platform from "./platform/index.js";
import type { ProcInfo } from "./platform/index.js";
import type { AgentShell } from "@agenters/shared";


const SHELL = /^(?:\S*\/)?(?:zsh|bash|sh|fish|dash)\s+(?:-\S+\s+)*-c\s/;

/** The command inside Claude's wrapper (eval '<command>'), else the shell's -c text. */
export function shellCommand(cmdline: string): string {
  const m = /\beval '((?:[^']|'\\'')*)'/.exec(cmdline);
  if (m) return m[1]!.replace(/'\\''/g, "'");
  return cmdline.replace(SHELL, "").trim();
}

/** Every process under `root` (not including it). */
export function descendants(root: number, procs: ProcInfo[]): ProcInfo[] {
  const kids = new Map<number, ProcInfo[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const out: ProcInfo[] = [];
  const queue = [root];
  while (queue.length) for (const k of kids.get(queue.shift()!) ?? []) (out.push(k), queue.push(k.pid));
  return out;
}

/** The shells running under an agent process. */
export function shellsOf(agentPid: number, procs: ProcInfo[] = platform.listProcesses(), now = Date.now()): AgentShell[] {
  const shells = procs.filter((p) => p.ppid === agentPid && SHELL.test(p.command));
  if (!shells.length) return [];
  const trees = shells.map((s) => [s, ...descendants(s.pid, procs)]);
  const ports = platform.listeningPorts(trees.flat().map((p) => p.pid));
  return shells.map((s, i) => {
    const out = platform.outputFileOf(s.pid);
    const task = out && /\/tasks\/([^/]+)\.output$/.exec(out.path);
    return {
      ...describe(s, trees[i]!, ports, now),
      background: !!task,
      taskId: task ? task[1] : undefined,
      output: out?.exists ? out.path : undefined,
      outputGone: out ? !out.exists : undefined,
    };
  });
}

/** One shell or server as listed: its whole process tree summed. */
function describe(s: ProcInfo, tree: ProcInfo[], ports: Map<number, number[]>, now: number): Omit<AgentShell, "background"> {
  return {
    pid: s.pid,
    command: shellCommand(s.command),
    startedAt: new Date(now - s.elapsedSec * 1000).toISOString(),
    runningSec: s.elapsedSec,
    cpu: Math.round(tree.reduce((a, p) => a + p.cpu, 0) * 10) / 10,
    memMb: Math.round(tree.reduce((a, p) => a + p.rssKb, 0) / 1024),
    processes: tree.length,
    ports: [...new Set(tree.flatMap((p) => ports.get(p.pid) ?? []))].sort((a, b) => a - b),
  };
}

/** Every listening port on the machine, kept a few seconds (open chats poll their shells). */
let portsCache: { at: number; ports: Map<number, number[]> } | undefined;
const allPorts = (now: number) => {
  if (!portsCache || now - portsCache.at > 5000) portsCache = { at: now, ports: platform.listeningPorts() };
  return portsCache.ports;
};

const inside = (cwd: string, dir: string) => cwd === dir || cwd.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * Servers left running in a project: a process listening on a port whose topmost ancestor was handed to the
 * system (parent pid 1) because the shell that started it exited, working in `dir`, and started between `from`
 * and `to` (ms). That's what `npm run dev &` or `nohup … &` from an agent's Bash leaves behind, but nothing
 * proves the agent started it (you might have, from a terminal), so stopping one asks first.
 */
export function detachedServers(dir: string, from: number, to: number, procs: ProcInfo[] = platform.listProcesses(), now = Date.now()): AgentShell[] {
  const ports = allPorts(now);
  if (!ports.size) return [];
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const roots = new Map<number, ProcInfo>();
  for (const pid of ports.keys()) {
    let p = byPid.get(pid);
    for (let hops = 0; p && p.ppid > 1 && hops < 32; hops++) p = byPid.get(p.ppid);
    if (!p || p.ppid !== 1 || p.pid === process.pid) continue;
    const started = now - p.elapsedSec * 1000;
    if (started >= from - 60_000 && started <= to + 60_000) roots.set(p.pid, p);
  }
  if (!roots.size) return [];
  const cwds = platform.cwdsOf([...roots.keys()]);
  return [...roots.values()]
    .filter((r) => {
      const cwd = cwds.get(r.pid);
      return !!cwd && (inside(cwd, dir) || inside(cwd, real(dir)));
    })
    .map((r) => {
      const d = describe(r, [r, ...descendants(r.pid, procs)], ports, now);
      // "/opt/…/Python -m http.server 8765" reads as "Python -m http.server 8765".
      return { ...d, command: d.command.replace(/^\/\S*\/([^/\s]+)/, "$1"), background: true, detached: true };
    });
}

/** The end of a file: up to `bytes`, starting at a line. */
export function tailFile(file: string, bytes = 16_000): { text: string; size: number } {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    return { text, size };
  } finally {
    fs.closeSync(fd);
  }
}

/** Stop a shell and everything it started: deepest first, then the shell. Returns how many were signalled. */
export function stopTree(pid: number, procs: ProcInfo[] = platform.listProcesses()): number {
  const all = [...descendants(pid, procs).reverse(), { pid }];
  let n = 0;
  for (const p of all) {
    try {
      platform.terminate(p.pid);
      n++;
    } catch {
      /* already gone */
    }
  }
  return n;
}
