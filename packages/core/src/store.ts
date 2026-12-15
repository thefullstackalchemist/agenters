import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { AccessEntry, AccessRow, AgenterEvent, EventRow, SessionRow, SessionStatus } from "./types.js";
import { redact, redactString } from "./redact.js";

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS sessions (
  id                TEXT PRIMARY KEY,
  agent             TEXT NOT NULL,
  external_id       TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'session' CHECK (kind IN ('session','subagent')),
  name              TEXT,
  cwd               TEXT,
  git_branch        TEXT,
  started_at        TEXT NOT NULL,
  last_seen         TEXT NOT NULL,
  status            TEXT NOT NULL,
  forked_from       TEXT REFERENCES sessions(id),
  parent_session_id TEXT REFERENCES sessions(id),
  transcript_path   TEXT,
  agent_type        TEXT
);
CREATE INDEX IF NOT EXISTS sessions_last_seen ON sessions(last_seen DESC);
CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_session_id);

CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL REFERENCES sessions(id),
  ts           TEXT NOT NULL,
  type         TEXT NOT NULL,
  tool         TEXT,
  summary      TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_session_ts ON events(session_id, ts);

CREATE TABLE IF NOT EXISTS access (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  kind       TEXT NOT NULL CHECK (kind IN ('dir','mcp','permission_rule','env')),
  value      TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT '',
  detail     TEXT,
  first_seen TEXT NOT NULL,
  PRIMARY KEY (session_id, kind, value, source)
);
`;

/** A session that started from /clear or a fork is linked to the latest session in the same cwd within this window. */
const LINEAGE_WINDOW_MS = 15 * 60 * 1000;

export interface SessionListItem extends SessionRow {
  event_count: number;
  subagent_count: number;
  last_summary: string | null;
}

export interface ListSessionsOptions {
  q?: string;
  status?: SessionStatus;
  agent?: string;
  limit?: number;
  includeSubagents?: boolean;
  projectDir?: string | string[];
}

export interface SearchHit {
  session: SessionListItem;
  events: EventRow[];
}

export interface IngestResult {
  eventId: number;
  sessionCreated: boolean;
  event: EventRow;
}

const likeEscape = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The project (git work tree) as it was when a turn started: a tree object in the project's own repo. */
export interface Checkpoint {
  at: string;
  root: string;
  tree: string;
}

const CHECKPOINTS_KEPT = 50;

export class Store {
  readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 3000");
    this.migrate();
  }

  private migrate(): void {
    const v = this.db.pragma("user_version", { simple: true }) as number;
    if (v < 1) {
      this.db.exec(SCHEMA_V1);
      this.db.pragma("user_version = 1");
    }
    if (v < 2) {
      this.db.exec(`
        ALTER TABLE sessions ADD COLUMN project_dir TEXT;
        ALTER TABLE sessions ADD COLUMN scratchpad_dir TEXT;
        ALTER TABLE sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'hook';
        UPDATE sessions SET project_dir = cwd WHERE project_dir IS NULL;
        CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_dir);
      `);
      this.db.pragma("user_version = 2");
    }
    if (v < 3) {
      // Chats the user deleted. History sync must not bring them back from the agent's own files.
      this.db.exec(`CREATE TABLE IF NOT EXISTS deleted_sessions (id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);`);
      this.db.pragma("user_version = 3");
    }
    if (v < 4) {
      // The project's files at the start of each turn (a git tree object), so a chat's changes can be shown and undone.
      this.db.exec(`CREATE TABLE IF NOT EXISTS checkpoints (session_id TEXT NOT NULL, at TEXT NOT NULL, root TEXT NOT NULL, tree TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS checkpoints_session ON checkpoints(session_id, at);`);
      this.db.pragma("user_version = 4");
    }
    if (v < 5) {
      // Chats imported with a slash-command record as their name (`<command-name>/clear…`). Imported ones are
      // dropped (not marked deleted): history sync brings back those with real content under a proper name, and
      // leaves out the empty ones `/clear` starts. Others just lose the bad name.
      const bad = `(name LIKE '<command-%' OR name LIKE '<local-command%')`;
      this.dropBadImports(bad);
      this.db.pragma("user_version = 5");
    }
    if (v < 6) {
      // Names you give projects in Agenters, by folder. Only the label changes: the folder, its git branches and
      // variant copies (grouped under their project's folder) are untouched.
      this.db.exec(`CREATE TABLE IF NOT EXISTS project_names (project_dir TEXT PRIMARY KEY, name TEXT NOT NULL);`);
      this.db.pragma("user_version = 6");
    }
    if (v < 7) {
      // As v5, for Claude Code's other records taken as names: `!` bash mode and background-task notices.
      const bad = `(name LIKE '<bash-%' OR name LIKE '<task-notification%' OR name LIKE '<user-memory-input%')`;
      this.dropBadImports(bad);
      this.db.pragma("user_version = 7");
    }
    if (v < 8) {
      // Terminal chats that ended with nothing in them (opened and quit, /clear, a launch with no prompt).
      for (const { id } of this.db.prepare(`SELECT id FROM sessions WHERE ${Store.EMPTY_HOOK_CHAT} AND status = 'ended'`).all() as { id: string }[]) this.dropIfEmpty(id);
      this.db.pragma("user_version = 8");
    }
  }

  /**
   * A chat seen only through hooks with no name and nothing said in it: Claude started without a message, or
   * with only slash commands (opened and quit, `/clear`, `/resume` into another chat, `/model`, an IDE or script
   * launch). Slash-command prompts are stored with the command as summary; a real prompt would have named it.
   * Nothing else points at it.
   */
  private static readonly EMPTY_HOOK_CHAT = `kind = 'session' AND origin = 'hook' AND name IS NULL
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = sessions.id
      AND e.type NOT IN ('session.start', 'session.end', 'stop', 'notification', 'memory.loaded', 'compact')
      AND NOT (e.type = 'prompt' AND (e.summary LIKE '/%' OR e.summary LIKE '<%' OR e.summary = '(empty prompt)')))
    AND NOT EXISTS (SELECT 1 FROM sessions c WHERE c.parent_session_id = sessions.id OR c.forked_from = sessions.id)
    AND NOT EXISTS (SELECT 1 FROM checkpoints k WHERE k.session_id = sessions.id)`;

  /** Empty chats (see EMPTY_HOOK_CHAT) that never ended and have been quiet since before `before` (ISO). */
  quietEmptyChats(before: string): SessionRow[] {
    return this.db.prepare(`SELECT * FROM sessions WHERE ${Store.EMPTY_HOOK_CHAT} AND status != 'ended' AND last_seen < ?`).all(before) as SessionRow[];
  }

  /**
   * Remove a chat that ended empty (see EMPTY_HOOK_CHAT), so it doesn't sit in the list as "Untitled chat".
   * Not marked deleted: resuming it brings it back. Returns whether it was removed.
   */
  dropIfEmpty(id: string): boolean {
    return this.db.transaction(() => {
      if (!this.db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND ${Store.EMPTY_HOOK_CHAT}`).get(id)) return false;
      this.db.prepare("DELETE FROM access WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM events WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
      return true;
    })();
  }

  /**
   * For the name clean-ups (v5, v7): drop imported chats named `bad` that nothing else holds on to (no events,
   * subagents or forks; history sync brings back any with real content), with their access and checkpoints;
   * the rest keep everything and just lose the name.
   */
  private dropBadImports(bad: string): void {
    this.db.exec(`
      CREATE TEMP TABLE bad_imports AS SELECT id FROM sessions WHERE origin = 'history' AND ${bad}
        AND id NOT IN (SELECT session_id FROM events) AND id NOT IN (SELECT parent_session_id FROM sessions WHERE parent_session_id IS NOT NULL)
        AND id NOT IN (SELECT forked_from FROM sessions WHERE forked_from IS NOT NULL);
      DELETE FROM access WHERE session_id IN (SELECT id FROM bad_imports);
      DELETE FROM checkpoints WHERE session_id IN (SELECT id FROM bad_imports);
      DELETE FROM sessions WHERE id IN (SELECT id FROM bad_imports);
      DROP TABLE bad_imports;
      UPDATE sessions SET name = NULL WHERE ${bad};
    `);
  }

  /** Record the start of a turn. Keeps the chat's first checkpoint and its latest CHECKPOINTS_KEPT. */
  addCheckpoint(sessionId: string, cp: Checkpoint): void {
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO checkpoints (session_id, at, root, tree) VALUES (?, ?, ?, ?)").run(sessionId, cp.at, cp.root, cp.tree);
      const all = this.checkpoints(sessionId);
      for (const old of all.slice(1, Math.max(1, all.length - CHECKPOINTS_KEPT))) this.db.prepare("DELETE FROM checkpoints WHERE session_id = ? AND at = ? AND tree = ?").run(sessionId, old.at, old.tree);
    })();
  }

  /** A chat's checkpoints, oldest first. */
  checkpoints(sessionId: string): Checkpoint[] {
    return this.db.prepare("SELECT at, root, tree FROM checkpoints WHERE session_id = ? ORDER BY at, rowid").all(sessionId) as Checkpoint[];
  }

  isDeleted(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM deleted_sessions WHERE id = ?").get(id);
  }

  /**
   * Delete a chat from Agenters: the session, its subagents, their events and access rows. Only Agenters'
   * record goes; the agent's own transcript files are untouched. Returns the ids removed.
   */
  deleteSession(id: string): string[] {
    return this.db.transaction(() => {
      const ids: string[] = [];
      const queue = [id];
      while (queue.length) {
        const cur = queue.shift()!;
        if (ids.includes(cur) || !this.getSession(cur)) continue;
        ids.push(cur);
        for (const c of this.db.prepare("SELECT id FROM sessions WHERE parent_session_id = ?").all(cur) as { id: string }[]) queue.push(c.id);
      }
      if (!ids.length) return ids;
      const marks = ids.map(() => "?").join(",");
      this.db.prepare(`UPDATE sessions SET forked_from = NULL WHERE forked_from IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM access WHERE session_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM events WHERE session_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM checkpoints WHERE session_id IN (${marks})`).run(...ids);
      // Children first (they reference their parent).
      for (const x of [...ids].reverse()) this.db.prepare("DELETE FROM sessions WHERE id = ?").run(x);
      const now = new Date().toISOString();
      for (const x of ids) this.db.prepare("INSERT OR REPLACE INTO deleted_sessions (id, deleted_at) VALUES (?, ?)").run(x, now);
      return ids;
    })();
  }

  close(): void {
    this.db.close();
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  }

  private upsertSession(
    id: string,
    fields: {
      agent: string;
      externalId: string;
      kind: "session" | "subagent";
      ts: string;
      name?: string;
      cwd?: string;
      gitBranch?: string;
      status?: SessionStatus;
      parentId?: string;
      transcriptPath?: string;
      agentType?: string;
      projectDir?: string;
      scratchpadDir?: string;
      /** Event types that may move an ended session back to active (a resumed session). */
      revive?: boolean;
    },
  ): boolean {
    const existing = this.getSession(id);
    const name = fields.name ? redactString(fields.name) : undefined;
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO sessions (id, agent, external_id, kind, name, cwd, git_branch, started_at, last_seen, status, parent_session_id, transcript_path, agent_type, project_dir, scratchpad_dir)
           VALUES (@id, @agent, @externalId, @kind, @name, @cwd, @gitBranch, @ts, @ts, @status, @parentId, @transcriptPath, @agentType, @projectDir, @scratchpadDir)`,
        )
        .run({
          id,
          agent: fields.agent,
          externalId: fields.externalId,
          kind: fields.kind,
          name: name ?? null,
          cwd: fields.cwd ?? null,
          gitBranch: fields.gitBranch ?? null,
          ts: fields.ts,
          status: fields.status ?? "running",
          parentId: fields.parentId ?? null,
          transcriptPath: fields.transcriptPath ?? null,
          agentType: fields.agentType ?? null,
          projectDir: fields.projectDir ?? fields.cwd ?? null,
          scratchpadDir: fields.scratchpadDir ?? null,
        });
      return true;
    }
    // Async hooks can arrive out of order: never let a late event revive an ended session,
    // except a new start or prompt (resume).
    let status = existing.status;
    if (fields.status && (existing.status !== "ended" || fields.revive)) status = fields.status;
    this.db
      .prepare(
        `UPDATE sessions SET
           last_seen = MAX(last_seen, @ts),
           status = @status,
           name = COALESCE(name, @name),
           cwd = COALESCE(@cwd, cwd),
           git_branch = COALESCE(@gitBranch, git_branch),
           parent_session_id = COALESCE(parent_session_id, @parentId),
           transcript_path = COALESCE(@transcriptPath, transcript_path),
           agent_type = COALESCE(agent_type, @agentType),
           project_dir = COALESCE(@projectDir, project_dir),
           scratchpad_dir = COALESCE(@scratchpadDir, scratchpad_dir)
         WHERE id = @id`,
      )
      .run({
        id,
        ts: fields.ts,
        status,
        name: name ?? null,
        cwd: fields.cwd ?? null,
        gitBranch: fields.gitBranch ?? null,
        parentId: fields.parentId ?? null,
        transcriptPath: fields.transcriptPath ?? null,
        agentType: fields.agentType ?? null,
        projectDir: fields.projectDir ?? null,
        scratchpadDir: fields.scratchpadDir ?? null,
      });
    return false;
  }

  private insertEvent(sessionId: string, ts: string, type: string, tool: string | undefined, summary: string, payload: unknown): EventRow {
    const row = {
      session_id: sessionId,
      ts,
      type,
      tool: tool ?? null,
      summary: redactString(summary),
      payload_json: JSON.stringify(redact(payload) ?? null),
    };
    const info = this.db
      .prepare("INSERT INTO events (session_id, ts, type, tool, summary, payload_json) VALUES (@session_id, @ts, @type, @tool, @summary, @payload_json)")
      .run(row);
    return { id: Number(info.lastInsertRowid), ...row } as EventRow;
  }

  addAccess(sessionId: string, entries: AccessEntry[], ts = new Date().toISOString()): void {
    const stmt = this.db.prepare(
      "INSERT OR IGNORE INTO access (session_id, kind, value, source, detail, first_seen) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const e of entries) stmt.run(sessionId, e.kind, redactString(e.value), e.source, e.detail ? redactString(e.detail) : null, ts);
  }

  /** Write one normalized event. Payload and summary are redacted here, before anything touches disk. */
  /**
   * Record a hook event. Events for a deleted chat are dropped, unless the user starts using it again
   * (a new prompt or session start), which brings it back.
   */
  ingest(ev: AgenterEvent, extra: { gitBranch?: string; projectDir?: string } = {}): IngestResult | undefined {
    return this.db.transaction((): IngestResult | undefined => {
      const root = ev.parentSessionId ?? ev.sessionId;
      if (this.isDeleted(root)) {
        if (ev.parentSessionId || (ev.type !== "session.start" && ev.type !== "prompt")) return undefined;
        this.db.prepare("DELETE FROM deleted_sessions WHERE id = ?").run(root);
      }
      // An end for a session never seen and with no transcript: nothing happened in it (e.g. `claude mcp list` or
      // `claude doctor`, which still fire Claude's SessionEnd hook). Not a chat. (A real chat's end can arrive
      // before its other events, but its transcript is there.)
      const path = ev.session.transcriptPath;
      if (ev.type === "session.end" && !ev.parentSessionId && !this.getSession(ev.sessionId) && !(path && fs.existsSync(path))) return undefined;
      if (ev.parentSessionId) {
        this.upsertSession(ev.parentSessionId, { agent: ev.agent, externalId: ev.externalSessionId, kind: "session", ts: ev.ts, cwd: ev.cwd });
      }
      const revive = ev.type === "session.start" || ev.type === "prompt";
      const created = this.upsertSession(ev.sessionId, {
        agent: ev.agent,
        externalId: ev.externalSessionId,
        kind: ev.session.kind,
        ts: ev.ts,
        name: ev.session.name,
        cwd: ev.cwd,
        gitBranch: ev.session.kind === "session" ? extra.gitBranch : undefined,
        status: ev.session.status,
        parentId: ev.parentSessionId,
        transcriptPath: ev.session.transcriptPath,
        agentType: ev.session.agentType,
        projectDir: ev.session.kind === "session" ? extra.projectDir : undefined,
        scratchpadDir: ev.session.scratchpadDir,
        revive,
      });
      if (created && ev.session.lineage && ev.cwd) this.linkLineage(ev.sessionId, ev.agent, ev.cwd, ev.ts);
      if (ev.child) {
        this.upsertSession(ev.child.sessionId, {
          agent: ev.agent,
          externalId: ev.externalSessionId,
          kind: "subagent",
          ts: ev.ts,
          name: ev.child.name,
          cwd: ev.cwd,
          status: ev.child.status,
          parentId: ev.sessionId,
          transcriptPath: ev.child.transcriptPath,
          agentType: ev.child.agentType,
          projectDir: extra.projectDir,
        });
      }
      const event = this.insertEvent(ev.sessionId, ev.ts, ev.type, ev.tool, ev.summary, ev.payload);
      if (ev.access?.length) this.addAccess(ev.sessionId, ev.access, ev.ts);
      return { eventId: event.id, sessionCreated: created, event };
    })();
  }

  /** Best-effort: the payload doesn't name the previous session, so use the latest one in the same cwd. */
  private linkLineage(id: string, agent: string, cwd: string, ts: string): void {
    const since = new Date(Date.parse(ts) - LINEAGE_WINDOW_MS).toISOString();
    const prev = this.db
      .prepare(
        `SELECT id FROM sessions WHERE agent = ? AND cwd = ? AND kind = 'session' AND id != ? AND last_seen >= ?
         ORDER BY last_seen DESC LIMIT 1`,
      )
      .get(agent, cwd, id, since) as { id: string } | undefined;
    if (prev) this.db.prepare("UPDATE sessions SET forked_from = ? WHERE id = ?").run(prev.id, id);
  }

  /** Explicit rename from the UI. Logged as a session.renamed event. */
  renameSession(id: string, name: string): EventRow | undefined {
    const clean = redactString(name.trim()).slice(0, 200);
    if (!clean) throw new Error("name must not be empty");
    return this.db.transaction(() => {
      const s = this.getSession(id);
      if (!s) return undefined;
      this.db.prepare("UPDATE sessions SET name = ? WHERE id = ?").run(clean, id);
      return this.insertEvent(id, new Date().toISOString(), "session.renamed", undefined, `Renamed "${s.name ?? "(unnamed)"}" → "${clean}"`, {
        from: s.name,
        to: clean,
      });
    })();
  }

  /** Record a non-hook event (e.g. an approval decision made in the desktop app). */
  logEvent(sessionId: string, type: string, summary: string, payload: unknown, tool?: string): EventRow | undefined {
    if (!this.getSession(sessionId)) return undefined;
    return this.insertEvent(sessionId, new Date().toISOString(), type, tool, summary, payload);
  }

  /**
   * Upsert a session found on disk (history import). Never overwrites a name or moves last_seen backwards;
   * marks the session as Agenters-started when `origin` is "agenters".
   */
  upsertHistorySession(s: {
    id: string;
    agent: string;
    externalId: string;
    cwd?: string;
    projectDir?: string;
    title?: string;
    gitBranch?: string;
    startedAt: string;
    lastSeen: string;
    transcriptPath?: string;
    origin?: "history" | "agenters";
  }): boolean {
    if (this.isDeleted(s.id)) return false;
    const existing = this.getSession(s.id);
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO sessions (id, agent, external_id, kind, name, cwd, git_branch, started_at, last_seen, status, transcript_path, project_dir, origin)
           VALUES (?, ?, ?, 'session', ?, ?, ?, ?, ?, 'ended', ?, ?, ?)`,
        )
        .run(s.id, s.agent, s.externalId, s.title ? redactString(s.title) : null, s.cwd ?? null, s.gitBranch ?? null, s.startedAt, s.lastSeen, s.transcriptPath ?? null, s.projectDir ?? s.cwd ?? null, s.origin ?? "history");
      return true;
    }
    this.db
      .prepare(
        `UPDATE sessions SET name = COALESCE(name, ?), last_seen = MAX(last_seen, ?), started_at = MIN(started_at, ?),
           cwd = COALESCE(cwd, ?), project_dir = COALESCE(project_dir, ?), git_branch = COALESCE(git_branch, ?),
           transcript_path = COALESCE(transcript_path, ?), origin = CASE WHEN ? = 'agenters' THEN 'agenters' ELSE origin END
         WHERE id = ?`,
      )
      .run(s.title ? redactString(s.title) : null, s.lastSeen, s.startedAt, s.cwd ?? null, s.projectDir ?? null, s.gitBranch ?? null, s.transcriptPath ?? null, s.origin ?? "history", s.id);
    return false;
  }

  setStatus(id: string, status: SessionStatus): void {
    this.db.prepare("UPDATE sessions SET status = ? WHERE id = ?").run(status, id);
  }

  /** Projects with session counts, most recently active first. */
  /** Names given to projects (folder → name). */
  projectNames(): Map<string, string> {
    return new Map((this.db.prepare("SELECT project_dir, name FROM project_names").all() as { project_dir: string; name: string }[]).map((r) => [r.project_dir, r.name]));
  }

  /** Name a project, or go back to its folder's name (empty). */
  setProjectName(dir: string, name: string): void {
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
    if (clean) this.db.prepare("INSERT INTO project_names (project_dir, name) VALUES (?, ?) ON CONFLICT(project_dir) DO UPDATE SET name = excluded.name").run(dir, clean);
    else this.db.prepare("DELETE FROM project_names WHERE project_dir = ?").run(dir);
  }

  listProjects(): { project_dir: string; sessions: number; last_seen: string }[] {
    return this.db
      .prepare(
        `SELECT project_dir, COUNT(*) AS sessions, MAX(last_seen) AS last_seen FROM sessions
         WHERE kind = 'session' AND project_dir IS NOT NULL GROUP BY project_dir ORDER BY last_seen DESC`,
      )
      .all() as { project_dir: string; sessions: number; last_seen: string }[];
  }

  /** How many chats each agent has in each project. */
  projectAgentCounts(): { project_dir: string; agent: string; sessions: number }[] {
    return this.db
      .prepare(`SELECT project_dir, agent, COUNT(*) AS sessions FROM sessions WHERE kind = 'session' AND project_dir IS NOT NULL GROUP BY project_dir, agent`)
      .all() as { project_dir: string; agent: string; sessions: number }[];
  }

  /** How many chats each agent has. */
  agentCounts(): { agent: string; sessions: number }[] {
    return this.db.prepare(`SELECT agent, COUNT(*) AS sessions FROM sessions WHERE kind = 'session' GROUP BY agent ORDER BY sessions DESC`).all() as { agent: string; sessions: number }[];
  }

  setGitBranch(id: string, branch: string): void {
    this.db.prepare("UPDATE sessions SET git_branch = ? WHERE id = ?").run(branch, id);
  }

  private static readonly LIST_SELECT = `
    SELECT s.*,
      (SELECT COUNT(*) FROM events e WHERE e.session_id = s.id) AS event_count,
      (SELECT COUNT(*) FROM sessions c WHERE c.parent_session_id = s.id) AS subagent_count,
      (SELECT e.summary FROM events e WHERE e.session_id = s.id ORDER BY e.ts DESC, e.id DESC LIMIT 1) AS last_summary
    FROM sessions s`;

  listSessions(opts: ListSessionsOptions = {}): SessionListItem[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (!opts.includeSubagents) where.push("s.kind = 'session'");
    if (opts.status) (where.push("s.status = ?"), params.push(opts.status));
    if (opts.agent) (where.push("s.agent = ?"), params.push(opts.agent));
    const dirs = (Array.isArray(opts.projectDir) ? opts.projectDir : opts.projectDir ? [opts.projectDir] : []).slice(0, 50);
    if (dirs.length) (where.push(`s.project_dir IN (${dirs.map(() => "?").join(",")})`), params.push(...dirs));
    if (opts.q) {
      const like = likeEscape(opts.q);
      where.push(
        `(s.name LIKE ? ESCAPE '\\' OR s.cwd LIKE ? ESCAPE '\\' OR s.git_branch LIKE ? ESCAPE '\\' OR s.id LIKE ? ESCAPE '\\')`,
      );
      params.push(like, like, like, like);
    }
    const sql = `${Store.LIST_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.last_seen DESC LIMIT ?`;
    params.push(Math.min(opts.limit ?? 200, 1000));
    return this.db.prepare(sql).all(...params) as SessionListItem[];
  }

  listChildren(parentId: string): SessionListItem[] {
    return this.db.prepare(`${Store.LIST_SELECT} WHERE s.parent_session_id = ? ORDER BY s.started_at`).all(parentId) as SessionListItem[];
  }

  listEvents(sessionId: string, opts: { limit?: number; includeSubagents?: boolean } = {}): EventRow[] {
    const ids = opts.includeSubagents
      ? [sessionId, ...(this.db.prepare("SELECT id FROM sessions WHERE parent_session_id = ?").all(sessionId) as { id: string }[]).map((r) => r.id)]
      : [sessionId];
    const marks = ids.map(() => "?").join(",");
    return this.db
      .prepare(`SELECT * FROM events WHERE session_id IN (${marks}) ORDER BY ts ASC, id ASC LIMIT ?`)
      .all(...ids, Math.min(opts.limit ?? 2000, 10000)) as EventRow[];
  }

  getEvent(id: number): EventRow | undefined {
    return this.db.prepare("SELECT * FROM events WHERE id = ?").get(id) as EventRow | undefined;
  }

  listAccess(sessionId: string): AccessRow[] {
    return this.db.prepare("SELECT * FROM access WHERE session_id = ? ORDER BY kind, value, source").all(sessionId) as AccessRow[];
  }

  /** Search session fields and event summaries/payloads across all sessions. */
  search(q: string, limit = 50): SearchHit[] {
    const like = likeEscape(q);
    const eventRows = this.db
      .prepare(
        `SELECT * FROM events WHERE summary LIKE ? ESCAPE '\\' OR payload_json LIKE ? ESCAPE '\\' ORDER BY ts DESC LIMIT 500`,
      )
      .all(like, like) as EventRow[];
    const bySession = new Map<string, EventRow[]>();
    for (const e of eventRows) {
      const list = bySession.get(e.session_id) ?? [];
      if (list.length < 5) list.push(e);
      bySession.set(e.session_id, list);
    }
    const sessionHits = this.listSessions({ q, includeSubagents: true, limit });
    const ids = new Set([...sessionHits.map((s) => s.id), ...bySession.keys()]);
    const hits: SearchHit[] = [];
    for (const id of ids) {
      const s = sessionHits.find((x) => x.id === id) ?? (this.db.prepare(`${Store.LIST_SELECT} WHERE s.id = ?`).get(id) as SessionListItem | undefined);
      if (s) hits.push({ session: s, events: bySession.get(id) ?? [] });
    }
    hits.sort((a, b) => (a.session.last_seen < b.session.last_seen ? 1 : -1));
    return hits.slice(0, limit);
  }
}
