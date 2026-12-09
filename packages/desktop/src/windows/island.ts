/**
 * Notch island: a small always-on-top panel that sits around the MacBook notch (or as a pill at the top
 * of the screen when there is no notch) and shows what agents are doing, with Approve / Deny inline.
 * The page is built by the UI package (packages/ui/island.html).
 */
import { BrowserWindow, ipcMain, screen } from "electron";
import path from "node:path";
import { platform } from "@agenters/core";
import type { ApprovalScope, DesktopState, IslandToast } from "@agenters/shared";

const WIN_W = 560;
const WIN_H = 330;

export class IslandWindow {
  private win: BrowserWindow | null = null;
  private state: DesktopState | null = null;
  private ready = false;

  constructor(
    private files: { uiDir: string; preload: string },
    private handlers: { decide: (id: string, d: "allow" | "deny", scope?: ApprovalScope) => void; open: (sessionId?: string) => void },
  ) {
    ipcMain.on("island:interactive", (_e, on: boolean) => this.win?.setIgnoreMouseEvents(!on, { forward: true }));
    ipcMain.on("island:decide", (_e, id: string, d: "allow" | "deny", scope?: ApprovalScope) => this.handlers.decide(id, d, scope));
    ipcMain.on("island:open", (_e, sessionId?: string) => this.handlers.open(sessionId));
    for (const ev of ["display-metrics-changed", "display-added", "display-removed"] as const) screen.on(ev as "display-added", () => this.place());
  }

  get visible(): boolean {
    return !!this.win && !this.win.isDestroyed();
  }

  /** Notch geometry of the primary display. Electron doesn't expose the notch, so infer it from the menu bar height. */
  private geometry() {
    const d = screen.getPrimaryDisplay();
    const menuBar = d.workArea.y - d.bounds.y;
    const notch = platform.isMac() && d.internal && menuBar >= 32;
    return { d, menuBar, notch, notchWidth: notch ? 200 : 0 };
  }

  show(): void {
    if (this.visible) return;
    const g = this.geometry();
    this.win = new BrowserWindow({
      width: WIN_W,
      height: WIN_H,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      fullscreenable: false,
      skipTaskbar: true,
      type: platform.isMac() ? "panel" : undefined,
      enableLargerThanScreen: true,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: this.files.preload },
    });
    this.win.setAlwaysOnTop(true, "screen-saver");
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setIgnoreMouseEvents(true, { forward: true });
    this.place();
    this.ready = false;
    const query = { notch: g.notch ? "1" : "0", menuBar: String(g.menuBar), notchWidth: String(g.notchWidth) };
    void this.win.loadFile(path.join(this.files.uiDir, "island.html"), { query }).then(() => {
      this.ready = true;
      this.push();
      this.win?.showInactive();
    });
    this.win.on("closed", () => (this.win = null));
  }

  hide(): void {
    this.win?.destroy();
    this.win = null;
  }

  private place() {
    if (!this.win) return;
    const { d } = this.geometry();
    this.win.setBounds({ x: Math.round(d.bounds.x + (d.bounds.width - WIN_W) / 2), y: d.bounds.y, width: WIN_W, height: WIN_H });
  }

  update(state: DesktopState): void {
    this.state = state;
    this.push();
  }

  toast(t: IslandToast): void {
    if (this.ready) this.win?.webContents.send("island:toast", t);
  }

  private push() {
    if (this.ready && this.state) this.win?.webContents.send("island:state", this.state);
  }
}
