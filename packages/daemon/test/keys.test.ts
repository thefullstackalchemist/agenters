import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SecretStore } from "@agenters/core";
import { KeyVault } from "../src/keys.js";

function vault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-keys-"));
  const m = new Map<string, string>();
  const secrets: SecretStore = { kind: "file", get: (a) => m.get(a), set: (a, v) => void m.set(a, v), delete: (a) => void m.delete(a) };
  return { v: new KeyVault(path.join(dir, "keys.json"), secrets), file: path.join(dir, "keys.json"), m };
}

describe("KeyVault", () => {
  it("keeps values out of the file and gives shared keys to agents", () => {
    const { v, file } = vault();
    const k = v.save({ name: "Stripe", env: "STRIPE_KEY", shared: true, value: "sk_test_123456" });
    v.save({ name: "Private", env: "PRIV", shared: false, value: "zzzz9999" });
    expect(k.hint).toBe("3456");
    expect(fs.readFileSync(file, "utf8")).not.toContain("sk_test");
    expect(v.env()).toEqual({ STRIPE_KEY: "sk_test_123456" });
    v.save({ id: k.id, shared: false });
    expect(v.env()).toEqual({});
    expect(v.value(k.id)).toBe("sk_test_123456");
    v.remove(k.id);
    expect(v.value(k.id)).toBeUndefined();
  });

  it("refuses bad or reserved variable names and a shared key without one", () => {
    const { v } = vault();
    expect(() => v.save({ name: "x", env: "PATH", shared: true, value: "1" })).toThrow(/agents need it/);
    expect(() => v.save({ name: "x", env: "lower", value: "1" })).toThrow(/capital/);
    expect(() => v.save({ name: "x", shared: true, value: "1" })).toThrow(/environment variable/);
    expect(() => v.save({ name: "x" })).toThrow(/value/);
  });
});
