#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_ADAPTERS } from "@agenters/daemon/builtins";
import {
  BUNDLED_HOOK_SCRIPT,
  agentersPaths,
  ensureConfig,
  loadConfig,
  platform,
  saveConfig,
} from "@agenters/core";

const HELP = `agenters — local control plane for AI coding agent sessions

Usage:
  agenters init [--agent <id>] [--node <cmd>]
                                 Install hooks for each agent (backs up its settings first)
  agenters uninstall [--agent <id>]
                                 Remove Agenters hooks from the agents' settings
  agenters start [--detach]      Run the daemon on 127.0.0.1 (foreground unless --detach)
  agenters stop                  Stop a detached daemon
  agenters status                Show config, hook install state and daemon health
  agenters open                  Open the web UI in your browser
  agenters url                   Print the web UI URL (contains your local token)
  agenters approvals on|off      Let the desktop app answer permission prompts
`;

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

/** Built-in agents that record through hooks, or just the one named with --agent. */
function hookAgents() {
  const want = option("agent");
  // Without --agent: only agents present on this machine (asking for one by name installs it regardless).
  const list = BUILTIN_ADAPTERS.filter((a) => a.hooks && (want ? a.id === want : (a.hooks.present?.() ?? true)));
  if (!list.length) throw new Error(want ? `no agent "${want}" with hooks (have: ${BUILTIN_ADAPTERS.map((a) => a.id).join(", ")})` : "no agent supports hooks");
  return list.map((a) => ({ id: a.id, name: a.displayName, hooks: a.hooks! }));
}

function installHookScript(): string {
  const paths = agentersPaths();
  fs.mkdirSync(paths.hooksDir, { recursive: true });
  fs.copyFileSync(BUNDLED_HOOK_SCRIPT, paths.hookScript);
  return paths.hookScript;
}

async function health(): Promise<{ ok: boolean; approvers?: number; version?: string } | undefined> {
  const cfg = loadConfig();
  if (!cfg) return undefined;
  try {
    const r = await fetch(`http://127.0.0.1:${cfg.port}/api/health`, { headers: { authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(1500) });
    return r.ok ? ((await r.json()) as { ok: boolean }) : undefined;
  } catch {
    return undefined;
  }
}

function uiUrl(): string {
  const cfg = ensureConfig();
  return `http://127.0.0.1:${cfg.port}/#token=${cfg.token}`;
}

async function main() {
  switch (cmd) {
    case "init": {
      const cfg = ensureConfig();
      const script = installHookScript();
      console.log(`Config:   ${agentersPaths().configFile} (port ${cfg.port})`);
      console.log(`Hook:     ${script}`);
      const agents = hookAgents();
      for (const a of agents) {
        const r = a.hooks.installHooks({ hookScriptPath: script, nodeCommand: option("node") ?? "node" });
        console.log(`\n${a.name}`);
        console.log(`  Settings: ${r.settingsPath} ${r.changed ? "(updated)" : "(already up to date)"}`);
        if (r.backupPath) console.log(`  Backup:   ${r.backupPath}`);
        console.log(`  Events:   ${r.events.join(", ")}`);
      }
      console.log(`\nNext: run \`agenters start\`, then start a new ${agents.map((a) => a.name).join(" / ")} session.`);
      if (!(await health())) console.log("(The daemon is not running yet. Hooks stay silent and harmless until it is.)");
      return;
    }
    case "uninstall": {
      for (const a of hookAgents()) {
        const r = a.hooks.uninstall({});
        console.log(r.changed ? `${a.name}: removed Agenters hooks from ${r.settingsPath} (backup: ${r.backupPath})` : `${a.name}: no Agenters hooks in ${r.settingsPath}`);
      }
      console.log(`Your data is kept in ${agentersPaths().dataDir}. Delete it manually if you want it gone.`);
      return;
    }
    case "start": {
      if (await health()) {
        console.log(`Daemon already running at http://127.0.0.1:${loadConfig()!.port}/`);
        return;
      }
      if (flag("detach")) {
        const paths = agentersPaths();
        fs.mkdirSync(paths.logDir, { recursive: true });
        const logFile = path.join(paths.logDir, "daemon.log");
        const out = fs.openSync(logFile, "a");
        const self = fileURLToPath(import.meta.url);
        const child = spawn(process.execPath, [self, "start"], { detached: true, stdio: ["ignore", out, out], windowsHide: true });
        child.unref();
        for (let i = 0; i < 30 && !(await health()); i++) await new Promise((r) => setTimeout(r, 100));
        console.log((await health()) ? `Daemon started (pid ${child.pid}). Logs: ${logFile}` : `Daemon did not come up; see ${logFile}`);
        return;
      }
      const { startDaemon } = await import("@agenters/daemon");
      const d = await startDaemon({ port: option("port") ? Number(option("port")) : undefined, hookScriptSource: BUNDLED_HOOK_SCRIPT });
      console.log(`Agenters daemon listening on ${d.url}`);
      console.log(`Open the UI: agenters open   (or ${d.url}#token=…, see \`agenters url\`)`);
      const shutdown = async () => {
        await d.stop();
        process.exit(0);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      return;
    }
    case "stop": {
      const pidFile = agentersPaths().pidFile;
      if (!fs.existsSync(pidFile)) return console.log("No daemon pid file; nothing to stop.");
      const pid = Number(fs.readFileSync(pidFile, "utf8"));
      try {
        platform.terminate(pid);
        console.log(`Stopped daemon (pid ${pid}).`);
      } catch {
        console.log(`Daemon (pid ${pid}) was not running.`);
        fs.rmSync(pidFile, { force: true });
      }
      return;
    }
    case "status": {
      const paths = agentersPaths();
      const cfg = loadConfig();
      const h = await health();
      console.log(`Config:     ${cfg ? paths.configFile : "missing (run `agenters init`)"}`);
      console.log(`Database:   ${paths.dbFile}`);
      for (const a of hookAgents()) console.log(`Hooks:      ${a.name}: ${a.hooks.isInstalled() ? "installed" : "not installed"}${a.hooks.location ? ` in ${a.hooks.location()}` : ""}`);
      console.log(`Daemon:     ${h ? `running on 127.0.0.1:${cfg!.port} (v${h.version})` : "not running"}`);
      if (cfg) console.log(`Approvals:  ${cfg.approvals.enabled ? `on (wait ${cfg.approvals.timeoutSec}s)` : "off"}${h ? `, ${h.approvers ?? 0} approver(s) connected` : ""}`);
      return;
    }
    case "url":
      console.log(uiUrl());
      return;
    case "open": {
      const { cmd: c, args: a } = platform.openUrlCommand(uiUrl());
      spawn(c, a, { stdio: "ignore", detached: true }).unref();
      if (!(await health())) console.log("Note: the daemon is not running. Start it with `agenters start`.");
      return;
    }
    case "approvals": {
      const on = args[1] === "on" ? true : args[1] === "off" ? false : undefined;
      if (on === undefined) throw new Error("usage: agenters approvals on|off");
      const cfg = ensureConfig();
      if (await health()) {
        await fetch(`http://127.0.0.1:${cfg.port}/api/config`, { method: "PATCH", headers: { authorization: `Bearer ${cfg.token}` }, body: JSON.stringify({ approvals: { enabled: on } }) });
      } else {
        cfg.approvals.enabled = on;
        saveConfig(cfg);
      }
      console.log(`Approvals ${on ? "on" : "off"}.`);
      return;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((e: Error) => {
  console.error(`agenters: ${e.message}`);
  process.exitCode = 1;
});
