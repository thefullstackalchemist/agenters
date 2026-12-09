import type { AgentAdapter, AgentersConfig, SecretStore, SessionActivity, SessionRow, Store } from "@agenters/core";
import type { Approvals } from "./approvals.js";
import type { ChatManager } from "./chats.js";
import type { Checkpoints } from "./checkpoints.js";
import type { BangRuns } from "./services/bang.js";
import type { LiveTracker } from "./services/live.js";
import type { UsageService } from "./services/usage.js";
import type { ConnectionsService } from "./githost/service.js";
import type { ScoutManager } from "./scouts/manager.js";
import type { ScoutStore } from "./scouts/store.js";
import type { AssistantService } from "./assistant/service.js";
import type { PatrolService } from "./scouts/patrols.js";
import type { VariantService } from "./variants.js";

/** A session row plus what the UI needs: live process, chat state and the computed activity. */
export type DecoratedSession = SessionRow & {
  live: { pid: number; kind: string | null } | null;
  chat: { active: boolean; busy: boolean; mode?: string };
  canChat: boolean;
  activity: SessionActivity;
};

/** Everything route handlers share. Built once in createDaemon. */
export interface DaemonContext {
  store: Store;
  adapters: Map<string, AgentAdapter>;
  config: AgentersConfig;
  configFile?: string;
  log: (msg: string) => void;
  broadcast: (type: string, data: unknown) => void;
  approverCount: () => number;
  approvals: Approvals;
  chats: ChatManager;
  checkpoints: Checkpoints;
  bang: BangRuns;
  live: LiveTracker;
  usage: UsageService;
  /** OS keychain (macOS) or a private file: API keys and scout credentials. */
  secrets: SecretStore;
  scoutStore: ScoutStore;
  assistant: AssistantService;
  scouts: ScoutManager;
  connections: ConnectionsService;
  patrols: PatrolService;
  variants: VariantService;
  /** Sessions whose agent process was started by Agenters (from the hook's `driven` flag or our runs). */
  drivenSessions: Set<string>;
  decorate: (s: SessionRow) => DecoratedSession;
  syncHistory: () => number;
}
