/**
 * Desktop app entry: menu-bar icon + panel, notch island, notifications, and the main window. All data
 * comes from the local daemon (started here unless the CLI already runs one).
 */
import { ASK_TITLE } from "@agenters/shared";
import type { Beacon, RemoteEvent } from "@agenters/shared";
import { describeBeacon, describe as describeRemote, worthNotifying } from "./remote-notify.js";
import { app, BrowserWindow, globalShortcut, Notification, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agentersPaths, ensureConfig, platform, type AgentAdapter } from "@agenters/core";
import { BUILTIN_ADAPTERS } from "@agenters/daemon/builtins";
import type { ApprovalScope, DesktopState } from "@agenters/shared";
import { DaemonClient } from "./daemon-client.js";
import { DesktopModel, stripPermissionPrefix, type PendingApproval } from "./model.js";
import { Notifier } from "./notifications.js";
import { AppTray } from "./tray.js";
import { IslandWindow } from "./windows/island.js";
import { PanelWindow } from "./windows/panel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const packaged = app.isPackaged;
const res = (...p: string[]) => (packaged ? path.join(process.resourcesPath, ...p) : path.join(here, "..", ...p));
const uiDir = packaged ? res("ui") : path.resolve(here, "../../ui/dist");
const hookSource = packaged ? res("hook", "agenters-hook.cjs") : path.join(here, "hook", "agenters-hook.cjs");
/** Passed by the login item so a login launch stays in the menu bar; a launch by hand opens the window. */
const HIDDEN_ARG = "--hidden";

// ---- desktop-only preferences (not part of the daemon config)
const prefsFile = () => path.join(agentersPaths().home, "desktop.json");
function loadPrefs(): { island: boolean } {
  try {
    return { island: true, ...JSON.parse(fs.readFileSync(prefsFile(), "utf8")) };
  } catch {
    return { island: true };
  }
}
function savePrefs(p: { island: boolean }) {
  try {
    fs.writeFileSync(prefsFile(), JSON.stringify(p, null, 2));
  } catch {
    /* ignore */
  }
}

let client: DaemonClient;
let model: DesktopModel;
let tray: AppTray;
let panel: PanelWindow | null = null;
let island: IslandWindow | null = null;
let notifier: Notifier;
let win: BrowserWindow | null = null;
let prefs = { island: true };

/** Open the main window, optionally at a chat or a route such as "/new". */
function openUi(sessionId?: string, route?: string) {
  const target = sessionId ? `/s/${encodeURIComponent(sessionId)}` : route;
  const go = (w: BrowserWindow) => target && void w.webContents.executeJavaScript(`location.hash = ${JSON.stringify(target)}`);
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 380,
      title: "Agenters",
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(here, "preload.cjs") },
    });
    // Links to other sites open in the browser, never inside the app window.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url) && !url.startsWith(client.base)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => !url.startsWith(client.base) && e.preventDefault());
    win.once("ready-to-show", () => win?.show());
    const w = win;
    void w.loadURL(`${client.base}/#token=${encodeURIComponent(client.config.token)}`).then(() => go(w));
  } else {
    go(win);
    win.show();
    win.focus();
  }
  if (platform.isMac()) app.dock?.show();
}

async function decide(id: string, decision: "allow" | "deny", scope: ApprovalScope = "once") {
  await client.send("POST", `/api/approvals/${encodeURIComponent(id)}`, { decision, scope });
}

function installHooks(adapter: AgentAdapter) {
  if (!adapter.hooks) return;
  const paths = agentersPaths();
  fs.mkdirSync(paths.hooksDir, { recursive: true });
  fs.copyFileSync(hookSource, paths.hookScript);
  // Packaged: use the app's own runtime as Node so users don't need Node installed.
  const r = adapter.hooks.installHooks(
    packaged ? { hookScriptPath: paths.hookScript, nodeCommand: process.execPath, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" } } : { hookScriptPath: paths.hookScript },
  );
  new Notification({ title: "Agenters", body: r.changed ? `${adapter.displayName} hooks installed. New sessions will be recorded.` : `${adapter.displayName} hooks are already installed.` }).show();
  refreshSettings();
}

function setIsland(on: boolean) {
  prefs.island = on;
  savePrefs(prefs);
  if (on) {
    island ??= new IslandWindow({ uiDir, preload: path.join(here, "preload-island.cjs") }, { decide: (id, d, scope) => void decide(id, d, scope), open: (id) => openUi(id) });
    island.show();
    island.update(model.state);
  } else island?.hide();
  refreshSettings();
}

function refreshSettings() {
  tray.setSettings({
    daemon: client.up ? `Daemon: 127.0.0.1:${client.config.port}` : "Daemon not running",
    hooks: BUILTIN_ADAPTERS.filter((a) => a.hooks && (a.hooks.present?.() ?? true)).map((a) => ({ name: a.displayName, installed: a.hooks!.isInstalled(), install: () => installHooks(a) })),
    approvals: {
      enabled: client.config.approvals.enabled,
      set: (on) => void client.send<{ approvals: typeof client.config.approvals }>("PATCH", "/api/config", { approvals: { enabled: on } }).then(refreshSettings),
    },
    island: platform.isMac() ? { on: !!island?.visible, set: setIsland } : undefined,
    login: { on: app.getLoginItemSettings().openAtLogin, set: (on) => (app.setLoginItemSettings({ openAtLogin: on, args: [HIDDEN_ARG] }), refreshSettings()) },
    open: () => openUi(),
    newChat: () => openUi(undefined, "/new"),
    quit: () => app.quit(),
  });
}

/** Push state to every window that shows it. */
function render(state: DesktopState) {
  panel?.update(state);
  island?.update(state);
  tray?.setPending(state.approvals.length);
}

/** One event from the daemon's stream. */
function onStreamEvent(type: string, data: Record<string, unknown>) {
  switch (type) {
    case "usage":
      return model.setUsage(data as never);
    case "config":
      Object.assign(client.config.approvals, (data as { approvals: typeof client.config.approvals }).approvals);
      return refreshSettings();
    case "approval.pending": {
      const a = data as unknown as PendingApproval;
      model.addApproval(a);
      if (!island?.visible)
        // A question or plan can't be answered with Allow/Deny buttons: the notification just opens the chat.
        notifier.show({
          key: `approval:${a.id}`,
          title: `${model.agentName(a.agent)} ${a.ask ? ASK_TITLE[a.ask.kind] : "wants permission"}`,
          body: stripPermissionPrefix(a.summary),
          sessionId: a.sessionId,
          approvalId: a.ask ? undefined : a.id,
        });
      return;
    }
    case "remote": {
      const events = ((data as { events?: RemoteEvent[] }).events ?? []).filter(worthNotifying);
      if (events.length > 3) return notifier.show({ key: "remote:batch", title: `${events.length} updates on your repos`, body: "Comments, reviews and pipelines", route: "/activity" });
      for (const e of events) notifier.show({ key: `remote:${e.id}`, ...describeRemote(e), route: "/activity" });
      return;
    }
    case "beacon": {
      const b = (data as { beacon?: Beacon }).beacon;
      if (b) notifier.show({ key: `beacon:${b.id}`, ...describeBeacon(b), route: "/activity" });
      return;
    }
    case "approval.resolved":
    case "approval.expired":
      model.removeApproval(data.id as string);
      return notifier.close(`approval:${data.id as string}`);
    case "chat": {
      const ev = (data as { event?: { type: string; ok?: boolean; error?: string } }).event;
      if (ev?.type === "delta") return; // too chatty
      model.refreshSoon();
      if (ev?.type === "started") void model.refreshAgents();
      if (ev?.type === "turn_end" && island) {
        const s = model.session(data.sessionId as string);
        const name = s?.name ?? model.agentName(s?.agent ?? "");
        island.toast(ev.ok ? { kind: "done", title: `${name} finished`, detail: s?.project, sessionId: s?.id } : { kind: "error", title: `${name} hit an error`, detail: ev.error, sessionId: s?.id });
      }
      return;
    }
    case "event":
      model.refreshSoon();
      return onAgentEvent(data);
    case "session":
    case "sessions":
    case "live":
      return model.refreshSoon();
  }
}

/** Hook events worth telling the user about: a session finished, or is waiting for input / permission. */
function onAgentEvent(data: Record<string, unknown>) {
  const ev = data.event as { type: string; summary: string; session_id: string; payload_json: string } | undefined;
  const session = data.session as { name?: string; agent?: string; project_dir?: string } | undefined;
  if (!ev) return;
  const title = session?.name ?? model.agentName(session?.agent ?? "");
  const idle = ev.type === "notification" && /"notification_type":"idle_prompt"/.test(ev.payload_json);
  if (island) {
    if (ev.type === "stop") island.toast({ kind: "done", title: `${title} finished`, detail: session?.project_dir ?? undefined, sessionId: ev.session_id });
    if (idle) island.toast({ kind: "input", title: `${title} is waiting for you`, detail: ev.summary, sessionId: ev.session_id });
    if (island.visible) return; // the island covers these; don't double up with system notifications
  }
  // When approvals are on, approval.pending already covers permission requests.
  if (ev.type === "permission.request" && !(client.config.approvals.enabled && platform.notificationsSupportActions()))
    notifier.show({ key: `perm:${ev.session_id}`, title: `${title} needs permission`, body: stripPermissionPrefix(ev.summary), sessionId: ev.session_id });
  else if (idle) notifier.show({ key: `idle:${ev.session_id}`, title: `${title} is waiting for you`, body: ev.summary, sessionId: ev.session_id });
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => openUi());
// macOS: opening the app again from Finder, Launchpad or Spotlight while it is already running.
app.on("activate", () => openUi());

/** System-wide: talk to Agenters from any app. */
const ASSISTANT_SHORTCUT = "CommandOrControl+Shift+Space";

app.whenReady().then(async () => {
  // Another app may own the shortcut; Agenters then just goes without it (⌘K still works inside).
  if (!globalShortcut.register(ASSISTANT_SHORTCUT, () => openUi(undefined, "/agenters"))) console.warn(`Agenters: ${ASSISTANT_SHORTCUT} is taken by another app`);
  app.setAppUserModelId("dev.agenters.app");
  if (platform.isMac()) app.dock?.hide(); // menu-bar app
  client = new DaemonClient(ensureConfig(), { entry: path.join(here, "daemon.mjs"), uiDir, hookSource, packaged });
  model = new DesktopModel(client, render);
  notifier = new Notifier({ decide: (id, d) => void decide(id, d), openSession: (id) => openUi(id), openRoute: (route) => openUi(undefined, route) });
  if (platform.trayHasClickEvents())
    panel = new PanelWindow(
      { uiDir, preload: path.join(here, "preload-panel.cjs") },
      { open: openUi, quit: () => app.quit(), refreshUsage: () => void model.refreshUsage(true), settings: () => tray.popUpSettings(), shown: () => void model.refreshSessions() },
    );
  tray = new AppTray(res("assets", "trayTemplate.png"), panel);
  refreshSettings();

  await client.ensure();
  void client.follow(onStreamEvent, (up) => {
    if (!up) model.clearApprovals();
    else void Promise.all([model.refreshAgents(), model.refreshSessions(), model.refreshUsage()]);
    refreshSettings();
  });
  prefs = loadPrefs();
  if (platform.isMac() && prefs.island) setIsland(true);
  // Sessions marked working/waiting go stale after a while without events; re-check occasionally.
  setInterval(() => void model.refreshSessions(), 60_000).unref();

  // Open the window on a normal launch; stay in the menu bar when started at login.
  const atLogin = app.getLoginItemSettings().wasOpenedAtLogin || process.argv.includes(HIDDEN_ARG);
  if (!atLogin || process.env.AGENTERS_OPEN_ON_START === "1") openUi();
});

// Closing the window keeps the menu-bar app running.
app.on("window-all-closed", () => {
  if (platform.isMac()) app.dock?.hide();
});
app.on("before-quit", () => client?.stop());
app.on("will-quit", () => globalShortcut.unregisterAll());
