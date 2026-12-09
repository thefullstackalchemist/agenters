/**
 * The only module allowed to branch on the operating system.
 * Everything else asks this module for OS-specific values.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Platform = "darwin" | "win32" | "linux";

export function currentPlatform(): Platform {
  const p = process.platform;
  return p === "darwin" || p === "win32" ? p : "linux";
}

export const isMac = () => currentPlatform() === "darwin";
export const isWindows = () => currentPlatform() === "win32";

/** Claude Code managed settings file, per the Claude Code settings docs. */
export function claudeManagedSettingsPath(platform: Platform = currentPlatform()): string {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/ClaudeCode/managed-settings.json";
    case "win32":
      return path.win32.join("C:\\Program Files", "ClaudeCode", "managed-settings.json");
    default:
      return "/etc/claude-code/managed-settings.json";
  }
}

/** Quote one argument for the shell Claude Code uses to run a hook command string. */
export function quoteShellArg(arg: string, platform: Platform = currentPlatform()): string {
  if (/^[A-Za-z0-9_./:@%+=-]+$/.test(arg)) return arg;
  if (platform === "win32") return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build a hook command string: `node "<script>" <agent>`.
 * `env` is prefixed POSIX-style (used to run the desktop app's bundled runtime as Node via
 * ELECTRON_RUN_AS_NODE=1). On Windows env prefixes are not supported yet and are dropped.
 */
export function buildHookCommand(
  nodeCommand: string,
  scriptPath: string,
  agent: string,
  platform: Platform = currentPlatform(),
  env: Record<string, string> = {},
): string {
  const prefix = platform === "win32" ? [] : Object.entries(env).map(([k, v]) => `${k}=${quoteShellArg(v, platform)}`);
  return [...prefix, ...[nodeCommand, scriptPath, agent].map((a) => quoteShellArg(a, platform))].join(" ");
}

/** File mode for files holding the local token. Ignored on Windows. */
export function privateFileMode(): number | undefined {
  return isWindows() ? undefined : 0o600;
}

/** Tray icon guidance for the desktop app. */
export function trayIconStyle(): { template: boolean; size: number } {
  return isMac() ? { template: true, size: 18 } : { template: false, size: 16 };
}

/** Whether tray icons emit click events (so a custom panel can open on click). Linux trays mostly only show a menu. */
export function trayHasClickEvents(): boolean {
  return isMac() || isWindows();
}

/** Whether OS notifications support action buttons (Approve / Deny / Open). */
export function notificationsSupportActions(): boolean {
  return isMac();
}

export function homeDir(): string {
  return os.homedir();
}

/** Command that opens a URL in the default browser. */
export function openUrlCommand(url: string, platform: Platform = currentPlatform()): { cmd: string; args: string[] } {
  if (platform === "darwin") return { cmd: "open", args: [url] };
  if (platform === "win32") return { cmd: "cmd", args: ["/c", "start", '""', url.replace(/&/g, "^&")] };
  return { cmd: "xdg-open", args: [url] };
}

/** Send a terminate signal to a process (Windows has no SIGTERM semantics; kill() still ends it). */
export function terminate(pid: number): void {
  process.kill(pid, isWindows() ? undefined : "SIGTERM");
}

/** True if a process with this pid exists (and we may signal it). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Interrupt the current operation of a process (Ctrl-C equivalent). */
export function interrupt(pid: number): void {
  process.kill(pid, isWindows() ? undefined : "SIGINT");
}

/**
 * The PATH a terminal would have. Apps opened from the Dock / Finder (macOS) or a desktop launcher (Linux)
 * start with a minimal PATH (/usr/bin:/bin:…), so agents they launch can't find node, pnpm, brew tools, …
 * Asks the user's login shell once (3s timeout) and merges in the usual install dirs. Windows: unchanged.
 */
export function loginShellPath(current = process.env.PATH ?? ""): string {
  if (isWindows()) return current;
  const home = os.homedir();
  let fromShell = "";
  try {
    const shell = process.env.SHELL || (isMac() ? "/bin/zsh" : "/bin/bash");
    const out = execFileSync(shell, ["-ilc", 'printf "__AGENTERS_PATH__%s__AGENTERS_PATH__" "$PATH"'], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
    fromShell = /__AGENTERS_PATH__(.*)__AGENTERS_PATH__/.exec(out)?.[1] ?? "";
  } catch {
    /* no shell, or it took too long: fall back to the usual dirs */
  }
  const usual = [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];
  const parts = [...fromShell.split(":"), ...current.split(":"), ...usual].filter(Boolean);
  return [...new Set(parts)].join(":");
}

/**
 * Find an executable. GUI apps on macOS don't inherit the shell PATH, so also look in the usual
 * install locations.
 */
export function findExecutable(name: string, extraDirs: string[] = []): string | undefined {
  const exts = isWindows() ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").concat([""]) : [""];
  const home = os.homedir();
  const common = isWindows()
    ? [path.join(home, ".local", "bin"), path.join(process.env.APPDATA ?? "", "npm")]
    : [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", path.join(home, ".npm-global", "bin"), path.join(home, ".bun", "bin")];
  const dirs = [...extraDirs, ...(process.env.PATH ?? "").split(path.delimiter), ...common].filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return undefined;
}

export { createSecretStore, type SecretStore } from "./secrets.js";

/**
 * Copy a folder fast. macOS: an APFS clone (`cp -c`), instant and sharing disk blocks until files change;
 * falls back to a normal copy on volumes without clones. Linux: reflink when the filesystem supports it.
 * Windows: a normal recursive copy.
 */
/**
 * Delete a folder tree. Inside Electron, `fs` treats .asar files as folders (and fails to remove them as such),
 * and a project's node_modules can hold one (the electron package does); this turns that off while deleting.
 */
export function removeDir(dir: string): void {
  const p = process as { noAsar?: boolean };
  const before = p.noAsar;
  p.noAsar = true;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    p.noAsar = before;
  }
}

export async function cloneDir(src: string, dst: string, platform: Platform = currentPlatform()): Promise<void> {
  const { execFile } = await import("node:child_process");
  const run = (cmd: string, args: string[]) =>
    new Promise<void>((resolve, reject) =>
      execFile(cmd, args, { timeout: 30 * 60_000, maxBuffer: 1_000_000 }, (err, _o, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve())),
    );
  if (platform === "darwin") {
    try {
      return await run("cp", ["-c", "-R", src, dst]);
    } catch {
      removeDir(dst);
      return run("cp", ["-R", src, dst]);
    }
  }
  if (platform === "linux") return run("cp", ["-R", "--reflink=auto", src, dst]);
  await fs.promises.cp(src, dst, { recursive: true, verbatimSymlinks: true });
}

/** One running process, from the OS process table. */
export interface ProcInfo {
  pid: number;
  ppid: number;
  /** Seconds since it started. */
  elapsedSec: number;
  /** CPU percent (ps's %cpu). */
  cpu: number;
  /** Resident memory in KB. */
  rssKb: number;
  command: string;
}

/** ps's elapsed time "[[dd-]hh:]mm:ss" in seconds. */
export function parseElapsed(etime: string): number {
  const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
  const parts = rest!.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [h, m, s] = parts as [number, number, number];
  return Number(days) * 86400 + h * 3600 + m * 60 + s;
}

/** Every process (macOS and Linux, via ps). Windows: none (not supported yet). */
export function listProcesses(): ProcInfo[] {
  if (isWindows()) return [];
  let out = "";
  try {
    out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,etime=,%cpu=,rss=,command="], { encoding: "utf8", timeout: 4000, maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return [];
  }
  return out.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: +m[1]!, ppid: +m[2]!, elapsedSec: parseElapsed(m[3]!), cpu: +m[4]!, rssKb: +m[5]!, command: m[6]! }] : [];
  });
}

/**
 * The file a process writes its output to (its stdout), if it's a file and not a terminal or pipe. `exists`
 * is false when the file was deleted while the process still writes to it. macOS: lsof; Linux: /proc.
 */
export function outputFileOf(pid: number): { path: string; exists: boolean } | undefined {
  try {
    let name: string | undefined;
    if (currentPlatform() === "linux") name = fs.readlinkSync(`/proc/${pid}/fd/1`).replace(/ \(deleted\)$/, "");
    else if (isMac()) name = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "1", "-Fn"], { encoding: "utf8", timeout: 3000 }).split("\n").find((l) => l.startsWith("n"))?.slice(1);
    if (!name?.startsWith("/")) return undefined;
    if (!fs.existsSync(name)) return name.startsWith("/dev/") ? undefined : { path: name, exists: false };
    return fs.statSync(name).isFile() ? { path: name, exists: true } : undefined;
  } catch {
    return undefined;
  }
}

/** Each process's working directory (not on Windows). */
export function cwdsOf(pids: number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (!pids.length || isWindows()) return out;
  if (currentPlatform() === "linux") {
    for (const pid of pids) {
      try {
        out.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        /* gone, or not ours */
      }
    }
    return out;
  }
  try {
    let pid = 0;
    for (const l of execFileSync("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"], { encoding: "utf8", timeout: 3000 }).split("\n")) {
      if (l.startsWith("p")) pid = Number(l.slice(1));
      else if (l.startsWith("n") && pid) out.set(pid, l.slice(1));
    }
  } catch {
    /* lsof exits 1 when it finds none */
  }
  return out;
}

/** TCP ports each of these processes listens on, or every process when `pids` is left out (lsof, where installed). */
export function listeningPorts(pids?: number[]): Map<number, number[]> {
  const ports = new Map<number, number[]>();
  if ((pids && !pids.length) || isWindows()) return ports;
  try {
    const only = pids ? ["-a", "-p", pids.join(",")] : [];
    const out = execFileSync("lsof", ["-iTCP", "-sTCP:LISTEN", "-P", "-n", ...only, "-Fpn"], { encoding: "utf8", timeout: 3000 });
    let pid = 0;
    for (const l of out.split("\n")) {
      if (l.startsWith("p")) pid = Number(l.slice(1));
      const m = /^n.*:(\d+)$/.exec(l);
      if (m && pid) {
        const list = ports.get(pid) ?? [];
        if (!list.includes(+m[1]!)) list.push(+m[1]!);
        ports.set(pid, list);
      }
    }
  } catch {
    /* lsof exits 1 when nothing listens */
  }
  return ports;
}

/**
 * Run a command line in the user's shell (as typed after "!" in the composer): $SHELL -c on macOS/Linux,
 * cmd /c on Windows. Output is capped; the process is killed after `timeoutMs`.
 */
/**
 * Run a program directly (no shell, so arguments are never re-parsed). Fails with its stderr (or stdout) when
 * it exits non-zero. For agents' own CLIs (e.g. `claude mcp add-json`).
 */
export function runFile(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 8_000_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, ...opts.env } }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).toString().trim().split("\n").slice(-4).join("\n")));
      else resolve(stdout.toString());
    });
  });
}

export interface ShellRunOptions {
  timeoutMs?: number;
  /** Each stream keeps its last this-many characters (the end of a long log is what matters). */
  maxBytes?: number;
  /** Output as it arrives. */
  onOutput?: (stream: "stdout" | "stderr", text: string) => void;
  /** The shell's pid, once started (to stop it and what it started). */
  onStart?: (pid: number | undefined) => void;
}

export function runShellCommand(command: string, cwd: string, opts: ShellRunOptions = {}): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
  const { timeoutMs = 120_000, maxBytes = 64_000, onOutput, onStart } = opts;
  return new Promise((resolve) => {
    const [bin, args] = isWindows() ? ["cmd.exe", ["/d", "/s", "/c", command]] : [process.env.SHELL || "/bin/sh", ["-c", command]];
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
    onStart?.(child.pid);
    let stdout = "";
    let stderr = "";
    const cap = (s: string, add: string) => (s + add).slice(-maxBytes);
    child.stdout.on("data", (d: Buffer) => {
      const t = d.toString("utf8");
      stdout = cap(stdout, t);
      onOutput?.("stdout", t);
    });
    child.stderr.on("data", (d: Buffer) => {
      const t = d.toString("utf8");
      stderr = cap(stderr, t);
      onOutput?.("stderr", t);
    });
    let timedOut = false;
    const t = setTimeout(() => ((timedOut = true), child.kill()), timeoutMs);
    child.on("error", (e) => (clearTimeout(t), resolve({ stdout, stderr: stderr + e.message, code: null, timedOut })));
    child.on("close", (code) => (clearTimeout(t), resolve({ stdout, stderr, code, timedOut })));
  });
}
