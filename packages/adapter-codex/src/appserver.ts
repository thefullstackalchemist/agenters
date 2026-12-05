/**
 * A minimal client for `codex app-server`: JSON-RPC over stdio, one JSON object per line, without the
 * "jsonrpc" field. Requests get an id and a reply; notifications don't; Codex also sends requests of its own
 * (approvals), answered through `onRequest`. Shapes: `codex app-server generate-ts`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Json = Record<string, unknown>;

/** The codex binary: on PATH, or where npm and Homebrew put it. */
export function findCodex(): string | undefined {
  const candidates = [
    ...(process.env.PATH ?? "").split(path.delimiter).map((d) => path.join(d, "codex")),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    path.join(os.homedir(), ".local", "bin", "codex"),
  ];
  return candidates.find((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
}

export class AppServer {
  readonly child: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buf = "";
  onNotification: (method: string, params: Json) => void = () => {};
  /** Answer a request from Codex; throw to reply with an error. */
  onRequest: (method: string, params: Json) => Promise<unknown> = async (m) => {
    throw new Error(`${m} isn't supported`);
  };

  constructor(bin: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
    this.child = spawn(bin, ["app-server"], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line) this.receive(line);
      }
    });
    const fail = (why: string) => {
      for (const p of this.pending.values()) p.reject(new Error(why));
      this.pending.clear();
    };
    this.child.on("exit", (code) => fail(`Codex exited${code === null ? "" : ` (code ${code})`}.`));
    this.child.on("error", (e) => fail(e.message));
  }

  private receive(line: string) {
    let m: Json;
    try {
      m = JSON.parse(line) as Json;
    } catch {
      return;
    }
    const id = m.id as number | string | undefined;
    if (id !== undefined && typeof m.method !== "string") {
      const p = this.pending.get(id as number);
      if (!p) return;
      this.pending.delete(id as number);
      if (m.error) p.reject(new Error(String((m.error as Json).message ?? "Codex refused the request.")));
      else p.resolve(m.result);
      return;
    }
    if (typeof m.method !== "string") return;
    const params = (m.params ?? {}) as Json;
    if (id === undefined) return this.onNotification(m.method, params);
    this.onRequest(m.method, params).then(
      (result) => this.write({ id, result }),
      (e: Error) => this.write({ id, error: { code: -32601, message: e.message } }),
    );
  }

  private write(msg: Json) {
    if (this.child.stdin.writable) this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  request<T = Json>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    this.write(params === undefined ? { method } : { method, params });
  }

  /** The handshake every session starts with. */
  async initialize(version: string) {
    await this.request("initialize", { clientInfo: { name: "agenters", title: "Agenters", version }, capabilities: null });
    this.notify("initialized");
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}
