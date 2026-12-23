import http from "node:http";
import path from "node:path";
import { agentersPaths, platform, sessionActivity, STALE_AFTER_MS, type AgentAdapter, type AgentersConfig, type SecretStore, type SessionRow, type Store } from "@agenters/core";
import { Approvals } from "./approvals.js";
import { ChatManager } from "./chats.js";
import type { DaemonContext, DecoratedSession } from "./context.js";
import { HttpError, safeEqual, sendJson, serveStatic } from "./http.js";
import { Router } from "./router.js";
import { agentRoutes } from "./routes/agents.js";
import { approvalRoutes } from "./routes/approvals.js";
import { assistantRoutes } from "./routes/assistant.js";
import { AssistantService } from "./assistant/service.js";
import { chatRoutes } from "./routes/chat.js";
import { ingestRoutes } from "./routes/ingest.js";
import { miscRoutes } from "./routes/misc.js";
import { connectionRoutes } from "./routes/connections.js";
import { ConnectionsService } from "./githost/service.js";
import { scoutRoutes } from "./routes/scouts.js";
import { keyRoutes } from "./routes/keys.js";
import { linearRoutes } from "./routes/linear.js";
import { puppetmasterRoutes } from "./routes/puppetmaster.js";
import { createPuppetmaster } from "./services/puppetmaster.js";
import { KeyVault } from "./keys.js";
import { patrolRoutes } from "./routes/patrols.js";
import { PatrolService } from "./scouts/patrols.js";
import { VariantService } from "./variants.js";
import { AutoFix } from "./githost/autofix.js";
import { variantRoutes } from "./routes/variants.js";
import { setVariantResolver } from "./services/projects.js";
import { sessionRoutes } from "./routes/sessions.js";
import { explorerRoutes } from "./routes/explorer.js";
import { changesRoutes } from "./routes/changes.js";
import { mcpRoutes } from "./routes/mcp.js";
import { Checkpoints } from "./checkpoints.js";
import { BangRuns } from "./services/bang.js";
import { shellRoutes } from "./routes/shells.js";
import { settingsRoutes } from "./routes/settings.js";
import { ScoutManager } from "./scouts/manager.js";
import { ScoutStore } from "./scouts/store.js";
import { syncHistory } from "./services/history.js";
import { LiveTracker } from "./services/live.js";
import { UsageService } from "./services/usage.js";

export { projectDirFor } from "./services/projects.js";
export type { DecoratedSession } from "./context.js";

/** How long a chat Agenters drives waits for Approve / Deny before the request is denied. */
const CHAT_PERMISSION_TIMEOUT_SEC = 60 * 60;
const HISTORY_SYNC_MS = 60_000;
/** How often to look for agent processes starting or stopping outside Agenters, while a client listens. */
const LIVE_WATCH_MS = 5_000;

export { VERSION } from "./version.js";
import { VERSION } from "./version.js";

export interface DaemonOptions {
  store: Store;
  config: AgentersConfig;
  adapters: Map<string, AgentAdapter>;
  /** Directory with the built UI (index.html). Optional. */
  uiDir?: string;
  /** Where to persist config changes (approvals toggle). Omit to keep them in memory. */
  configFile?: string;
  /** Import sessions from agents' on-disk history (default true). Tests turn it off. */
  syncHistory?: boolean;
  /** How often to refresh plan usage while a client is connected (ms). 0 turns polling off (tests). Default 3 min. */
  usagePollMs?: number;
  log?: (msg: string) => void;
  /** How often to look for connections due a check (ms). 0 turns polling off (tests). Default 15s. */
  connectionsTickMs?: number;
  /** How often to look for patrols due a run (ms). 0 turns patrols off (tests). Default 30s. */
  patrolsTickMs?: number;
  /** Secret store (default: the OS keychain, or ~/.agenters/secrets.json where there is none). */
  secrets?: SecretStore;
}

interface SseClient {
  res: http.ServerResponse;
  approver: boolean;
}

export function createDaemon(opts: DaemonOptions) {
  const { store, adapters, config } = opts;
  const log = opts.log ?? ((m: string) => process.stderr.write(`[agenters] ${m}\n`));
  const clients = new Set<SseClient>();
  const broadcast = (type: string, data: unknown) => {
    const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.res.write(frame);
  };
  const approverCount = () => [...clients].filter((c) => c.approver).length;

  const approvals = new Approvals((kind, a, decision) => {
    broadcast(`approval.${kind}`, { ...a, decision });
    if (kind === "resolved" && decision) {
      const row = store.logEvent(a.sessionId, "approval.decision", `${decision === "allow" ? "Approved" : "Denied"} in Agenters: ${a.summary}`, { approvalId: a.id, decision }, a.tool);
      if (row) broadcast("event", { event: row, session: store.getSession(a.sessionId) });
    }
  });
  const checkpoints = new Checkpoints(store, log, process.env.AGENTERS_CHECKPOINTS !== "off");
  const chats = new ChatManager(adapters, store, broadcast, (subject, signal) => approvals.wait(subject, CHAT_PERMISSION_TIMEOUT_SEC, signal), checkpoints);
  const live = new LiveTracker(adapters, () => chats.ownedPids(), log);
  live.watch(LIVE_WATCH_MS, () => clients.size > 0, (list) => broadcast("live", { count: list.length }));
  const paths = agentersPaths();
  const secrets = opts.secrets ?? platform.createSecretStore(paths.secretsFile);
  const scoutStore = new ScoutStore(paths.scoutsDir, paths.scoutLogsDir, secrets);
  const scouts = new ScoutManager(scoutStore, adapters, paths.runDir, broadcast, log);
  scouts.sweep();
  const connections = new ConnectionsService(path.join(paths.home, "connections.json"), path.join(paths.dataDir, "remote-events.json"), secrets, broadcast, log);
  connections.start(opts.connectionsTickMs ?? 15_000);
  const patrols = new PatrolService(path.join(paths.home, "patrols.json"), path.join(paths.dataDir, "beacons.json"), scoutStore, scouts, broadcast, log);
  patrols.start(opts.patrolsTickMs ?? 30_000);
  const variants = new VariantService(path.join(paths.home, "variants.json"), () => opts.config.variantsRoot ?? path.join(paths.home, "variants"), broadcast, log);
  variants.recover();
  const keys = new KeyVault(path.join(paths.home, "keys.json"), secrets);
  chats.env = () => keys.env();
  setVariantResolver((cwd) => variants.forPath(cwd)?.project);
  const usage = new UsageService(adapters, (u) => broadcast("usage", u), opts.usagePollMs ?? 3 * 60_000, () => clients.size > 0);

  function decorate(s: SessionRow): DecoratedSession {
    const proc = live.forSession(s);
    const chat = chats.status(s.id);
    return {
      ...s,
      live: proc ? { pid: proc.pid, kind: proc.kind ?? null } : null,
      chat,
      canChat: !!adapters.get(s.agent)?.chat && s.kind === "session",
      activity: sessionActivity({ status: s.status, lastSeen: s.last_seen, live: !!proc, chatBusy: chat.busy }),
    };
  }

  const base: Omit<DaemonContext, "assistant" | "puppetmaster"> = {
    store,
    adapters,
    config,
    configFile: opts.configFile,
    log,
    broadcast,
    approverCount,
    approvals,
    chats,
    checkpoints,
    bang: new BangRuns(broadcast),
    live,
    usage,
    secrets,
    scoutStore,
    scouts,
    connections,
    patrols,
    variants,
    keys,
    drivenSessions: new Set(),
    decorate,
    syncHistory: () => {
      const n = syncHistory(adapters, store, log);
      if (n) broadcast("sessions", { imported: n });
      // Empty chats left behind without an end (a /resume'd or abandoned session): gone once quiet half an hour.
      const quiet = store
        .quietEmptyChats(new Date(Date.now() - STALE_AFTER_MS).toISOString())
        .filter((s) => !base.live.forSession(s) && !base.chats.status(s.id).active && store.dropIfEmpty(s.id));
      if (quiet.length) broadcast("sessions", { deleted: quiet.map((s) => s.id) });
      return n;
    },
  };
  const ctx: DaemonContext = Object.assign(base, {
    assistant: new AssistantService(base, path.join(paths.home, "assistant.json"), broadcast),
    puppetmaster: createPuppetmaster(base, path.join(paths.home, "puppetmaster.json")),
  });

  // ---- history import: once at start, then every minute
  let historyTimer: NodeJS.Timeout | undefined;
  if (opts.syncHistory !== false) {
    const run = (first: boolean) => {
      try {
        const n = ctx.syncHistory();
        if (first && n) log(`imported ${n} sessions from history`);
      } catch (e) {
        log(`history sync failed: ${(e as Error).message}`);
      }
    };
    setImmediate(() => run(true));
    historyTimer = setInterval(() => run(false), HISTORY_SYNC_MS);
    historyTimer.unref();
  }

  // ---- routes
  const router = new Router();
  router.get("/api/health", () => ({ ok: true, version: VERSION, approvals: config.approvals, approvers: approverCount(), adapters: [...adapters.keys()] }));
  router.get("/api/stream", ({ req, res, url }) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(`event: hello\ndata: ${JSON.stringify({ version: VERSION, approvals: config.approvals })}\n\n`);
    const client: SseClient = { res, approver: url.searchParams.get("approver") === "1" };
    clients.add(client);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(client);
      if (client.approver && approverCount() === 0) approvals.releaseAll(); // driven chats keep waiting for the UI
    });
    return undefined;
  });
  ingestRoutes(router, ctx);
  agentRoutes(router, ctx);
  sessionRoutes(router, ctx);
  shellRoutes(router, ctx);
  changesRoutes(router, ctx);
  explorerRoutes(router, ctx);
  mcpRoutes(router, ctx);
  chatRoutes(router, ctx);
  approvalRoutes(router, ctx);
  miscRoutes(router, ctx);
  settingsRoutes(router, ctx);
  const autofix = new AutoFix(ctx, log);
  connections.onFresh = (events) => void autofix.handle(events);
  scoutRoutes(router, ctx);
  patrolRoutes(router, ctx);
  assistantRoutes(router, ctx);
  variantRoutes(router, ctx);
  connectionRoutes(router, ctx);
  keyRoutes(router, ctx);
  linearRoutes(router, ctx);
  puppetmasterRoutes(router, ctx);

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const port = (server.address() as { port: number } | null)?.port;
    // DNS-rebinding guard: only accept our own loopback host names.
    const host = req.headers.host ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "bad host");
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (req.method === "GET" && url.pathname === "/healthz") return sendJson(res, 200, { ok: true, app: "agenters", version: VERSION });

    const isApi = url.pathname.startsWith("/api/") || url.pathname === "/events";
    if (!isApi) {
      if (req.method === "GET" && serveStatic(opts.uiDir, res, url.pathname)) return;
      throw new HttpError(404, "not found");
    }
    const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? url.searchParams.get("token") ?? "";
    if (!safeEqual(auth, config.token)) throw new HttpError(401, "unauthorized");

    const hit = router.match(req.method ?? "GET", url.pathname);
    if (!hit) throw new HttpError(404, "not found");
    const body = await hit.handler({ req, res, url, params: hit.params });
    if (body !== undefined && !res.headersSent) sendJson(res, 200, body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) log(`error: ${(err as Error)?.stack ?? String(err)}`);
      if (!res.headersSent) sendJson(res, status, { error: (err as Error)?.message ?? "error", ...(err instanceof HttpError ? err.extra : {}) });
      else res.end();
    });
  });

  return {
    server,
    approvals,
    chats,
    syncHistory: ctx.syncHistory,
    listen(port = config.port, host = "127.0.0.1"): Promise<number> {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve((server.address() as { port: number }).port);
        });
      });
    },
    async close(): Promise<void> {
      if (historyTimer) clearInterval(historyTimer);
      usage.close();
      live.close();
      chats.closeAll();
      patrols.stop();
      scouts.closeAll();
      connections.close();
      approvals.releaseAll();
      for (const c of clients) c.res.end();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export type Daemon = ReturnType<typeof createDaemon>;
