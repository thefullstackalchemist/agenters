/**
 * Keys: API keys and tokens you keep in Agenters. Values live in the secret store (the macOS keychain) as
 * `key:<id>`; keys.json holds only names, settings and the last 4 characters. A shared key is given to chats
 * Agenters starts as an environment variable (never to scouts, which stay isolated).
 */
import crypto from "node:crypto";
import { readJson, writeJson, type SecretStore } from "@agenters/core";
import type { KeyInfo } from "@agenters/shared";
import { HttpError } from "./http.js";

/** Variables that change how a process runs, not credentials: never overridden. */
const RESERVED = /^(PATH|HOME|USER|SHELL|TMPDIR|PWD|LANG|TERM|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|AGENTERS_.*|CLAUDE_CODE_.*)$/;

export function checkEnvName(name: string): void {
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) throw new HttpError(400, "Environment names use capital letters, digits and _, like LINEAR_API_KEY.");
  if (RESERVED.test(name)) throw new HttpError(400, `${name} isn't a key: agents need it as it is.`);
}

export class KeyVault {
  constructor(
    private file: string,
    private secrets: SecretStore,
  ) {}

  list(): KeyInfo[] {
    return readJson<KeyInfo[]>(this.file, []);
  }

  get(id: string): KeyInfo | undefined {
    return this.list().find((k) => k.id === id);
  }

  /** The key's value (daemon side only). */
  value(id: string): string | undefined {
    return this.get(id) ? this.secrets.get(`key:${id}`) : undefined;
  }

  /** Add or change a key. `id` picks a well-known one (e.g. Linear's); a new value is required for a new key. */
  save(b: { id?: string; name?: string; env?: string; shared?: boolean; note?: string; value?: string }): KeyInfo {
    const list = this.list();
    const old = b.id ? list.find((k) => k.id === b.id) : undefined;
    const value = typeof b.value === "string" ? b.value.trim() : "";
    if (!old && !value) throw new HttpError(400, "Paste the key's value.");
    if (value.length > 8192) throw new HttpError(400, "That's too long for a key.");
    const name = (b.name ?? old?.name ?? "").trim().slice(0, 80);
    if (!name) throw new HttpError(400, "Give the key a name.");
    const env = (b.env ?? old?.env ?? "").trim() || undefined;
    if (env) checkEnvName(env);
    const shared = b.shared ?? old?.shared ?? false;
    if (shared && !env) throw new HttpError(400, "Pick the environment variable agents get it as.");
    const id = old?.id ?? b.id ?? crypto.randomBytes(5).toString("hex");
    if (env && list.some((k) => k.id !== id && k.env === env && k.shared && shared)) throw new HttpError(409, `Another shared key is already ${env}.`);
    const now = new Date().toISOString();
    if (value) this.secrets.set(`key:${id}`, value);
    const k: KeyInfo = { id, name, env, shared, note: (b.note ?? old?.note ?? "").trim().slice(0, 300) || undefined, hint: value ? value.slice(-4) : old!.hint, createdAt: old?.createdAt ?? now, updatedAt: now };
    writeJson(this.file, old ? list.map((x) => (x.id === id ? k : x)) : [...list, k]);
    return k;
  }

  remove(id: string): void {
    this.secrets.delete(`key:${id}`);
    writeJson(this.file, this.list().filter((k) => k.id !== id));
  }

  /** What chats get: every shared key as its variable. */
  env(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of this.list())
      if (k.shared && k.env) {
        const v = this.secrets.get(`key:${k.id}`);
        if (v) out[k.env] = v;
      }
    return out;
  }
}
