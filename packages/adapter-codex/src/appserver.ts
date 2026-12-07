/**
 * A minimal client for Codex's app-server: JSON-RPC, one JSON object per message, without the "jsonrpc"
 * field. Requests get an id and a reply; notifications don't; Codex also sends requests of its own
 * (approvals), answered through `onRequest`. Shapes: `codex app-server generate-ts`.
 *
 * Two ways in:
 * - shared: Codex in a terminal runs one background app-server for all its windows, reachable as a
 *   WebSocket on $CODEX_HOME/app-server-control/app-server-control.sock. Joining it means a chat open in a
 *   terminal can be continued from Agenters at the same time (both see every message), instead of failing
 *   with "thread … already has an active writer".
 * - own: no shared server running, so `codex app-server` is started for this chat over stdio.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { platform } from "@agenters/core";
import { codexHome } from "./hooks.js";

type Json = Record<string, unknown>;

/** The codex binary: on PATH or in the usual install places (npm, Homebrew), also on Windows. */
export const findCodex = (): string | undefined => platform.findExecutable("codex");

export const sharedSocketPath = (home = codexHome()) => path.join(home, "app-server-control", "app-server-control.sock");

/** A message pipe to an app-server: send a JSON text, get JSON texts back. */
interface Transport {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: (why: string) => void): void;
  close(): void;
}

/** `codex app-server` over stdio: newline-delimited JSON. */
function stdioTransport(child: ChildProcessWithoutNullStreams): Transport {
  let buf = "";
  const msg: ((t: string) => void)[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) for (const cb of msg) cb(line);
    }
  });
  return {
    send: (text) => void (child.stdin.writable && child.stdin.write(text + "\n")),
    onMessage: (cb) => void msg.push(cb),
    onClose(cb) {
      child.on("exit", (code) => cb(`Codex exited${code === null ? "" : ` (code ${code})`}.`));
      child.on("error", (e) => cb(e.message));
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

/** A WebSocket client over a Unix socket: just text frames, ping/pong, close (RFC 6455). */
function connectWebSocket(socketPath: string, timeoutMs = 3000): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ path: socketPath });
    const timer = setTimeout(() => (s.destroy(), reject(new Error("Codex's shared server didn't answer."))), timeoutMs);
    const msg: ((t: string) => void)[] = [];
    const closed: ((why: string) => void)[] = [];
    let buf = Buffer.alloc(0);
    let upgraded = false;
    let parts: Buffer[] = [];
    const frame = (op: number, payload: Buffer) => {
      const mask = crypto.randomBytes(4);
      const n = payload.length;
      const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
      if (n >= 126) {
        head[0] = 0x80 | op;
        head[1] = 0x80 | (n < 65536 ? 126 : 127);
        if (n < 65536) head.writeUInt16BE(n, 2);
        else head.writeBigUInt64BE(BigInt(n), 2);
      }
      const body = Buffer.alloc(n);
      for (let i = 0; i < n; i++) body[i] = payload[i]! ^ mask[i % 4]!;
      if (!s.destroyed) s.write(Buffer.concat([head, mask, body]));
    };
    const transport: Transport = {
      send: (text) => frame(0x1, Buffer.from(text)),
      onMessage: (cb) => void msg.push(cb),
      onClose: (cb) => void closed.push(cb),
      close: () => (frame(0x8, Buffer.alloc(0)), s.end()),
    };
    s.on("connect", () =>
      s.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`),
    );
    s.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const status = buf.subarray(0, end).toString().split("\r\n")[0] ?? "";
        buf = buf.subarray(end + 4);
        clearTimeout(timer);
        if (!/^HTTP\/1\.1 101/.test(status)) return s.destroy(), reject(new Error(`Codex's shared server refused: ${status}`));
        upgraded = true;
        resolve(transport);
      }
      while (buf.length >= 2) {
        let len = buf[1]! & 0x7f;
        let off = 2;
        if (len === 126) (len = buf.readUInt16BE(2), (off = 4));
        else if (len === 127) (len = Number(buf.readBigUInt64BE(2)), (off = 10));
        if (buf.length < off + len) return;
        const fin = (buf[0]! & 0x80) !== 0;
        const op = buf[0]! & 0x0f;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (op === 0x9) frame(0xa, payload);
        else if (op === 0x8) s.end();
        else if (op === 0x1 || op === 0x0) {
          parts.push(payload);
          if (fin) {
            const text = Buffer.concat(parts).toString("utf8");
            parts = [];
            for (const cb of msg) cb(text);
          }
        }
      }
    });
    s.on("error", (e) => (upgraded ? closed.forEach((cb) => cb(e.message)) : (clearTimeout(timer), reject(e))));
    s.on("close", () => upgraded && closed.forEach((cb) => cb("Codex's shared server closed the connection.")));
  });
}

export class AppServer {
  /** The process this client started; undefined when joined to Codex's shared server. */
  readonly child?: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  onNotification: (method: string, params: Json) => void = () => {};
  /** Answer a request from Codex; throw to reply with an error, or never settle to leave it to another client. */
  onRequest: (method: string, params: Json) => Promise<unknown> = async (m) => {
    throw new Error(`${m} isn't supported`);
  };
  /** Called once when the connection ends. */
  onClose: (why: string) => void = () => {};

  private constructor(private transport: Transport, child?: ChildProcessWithoutNullStreams) {
    this.child = child;
    transport.onMessage((t) => this.receive(t));
    let ended = false;
    transport.onClose((why) => {
      if (ended) return;
      ended = true;
      for (const p of this.pending.values()) p.reject(new Error(why));
      this.pending.clear();
      this.onClose(why);
    });
  }

  /** Join Codex's shared server when it's running, else start one for this client. */
  static async open(bin: string, opts: { cwd?: string; env?: Record<string, string>; shared?: boolean } = {}): Promise<AppServer> {
    if (opts.shared !== false) {
      try {
        // Connect to the link's target: Codex keeps the socket at a short path (Unix sockets allow ~104 chars).
        return new AppServer(await connectWebSocket(fs.realpathSync(sharedSocketPath())));
      } catch {
        /* not running (or not answering): start our own */
      }
    }
    const child = spawn(bin, ["app-server"], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] });
    return new AppServer(stdioTransport(child), child);
  }

  private receive(text: string) {
    let m: Json;
    try {
      m = JSON.parse(text) as Json;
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
      (result) => this.transport.send(JSON.stringify({ id, result })),
      (e: Error) => this.transport.send(JSON.stringify({ id, error: { code: -32601, message: e.message } })),
    );
  }

  request<T = Json>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.transport.send(JSON.stringify({ id, method, params }));
    });
  }

  notify(method: string, params?: unknown) {
    this.transport.send(JSON.stringify(params === undefined ? { method } : { method, params }));
  }

  /** The handshake every session starts with. */
  async initialize(version: string) {
    await this.request("initialize", { clientInfo: { name: "agenters", title: "Agenters", version }, capabilities: null });
    this.notify("initialized");
  }

  /** Disconnect: ends our own server, or just leaves the shared one (it keeps serving the terminal). */
  close() {
    this.transport.close();
  }
}
