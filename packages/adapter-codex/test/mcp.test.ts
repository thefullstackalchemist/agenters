import { describe, expect, it } from "vitest";
import { codexAddArgs, codexMcpServer } from "../src/mcp.js";

describe("Codex MCP servers", () => {
  it("reads codex mcp list --json without secret values", () => {
    const s = codexMcpServer({ name: "demo", enabled: true, transport: { type: "stdio", command: "npx", args: ["-y", "x"], env: { API_KEY: "secret" }, env_vars: ["PATH_X"] } });
    expect(s).toEqual({ name: "demo", scope: "user", transport: "stdio", command: "npx", args: ["-y", "x"], url: undefined, envKeys: ["API_KEY", "PATH_X"], headerKeys: [], enabled: true });
    expect(codexMcpServer({ name: "web", enabled: false, transport: { type: "streamable_http", url: "https://x/mcp", bearer_token_env_var: "TOKEN" } })).toMatchObject({ transport: "http", url: "https://x/mcp", headerKeys: ["Authorization"], enabled: false });
  });

  it("builds codex mcp add arguments (env as single --env=K=V words, the command after --)", () => {
    expect(codexAddArgs({ name: "demo", transport: "stdio", command: "npx", args: ["-y", "x"], env: { K: "v" } })).toEqual(["mcp", "add", "demo", "--env=K=v", "--", "npx", "-y", "x"]);
    expect(codexAddArgs({ name: "web", transport: "http", url: "https://x/mcp" })).toEqual(["mcp", "add", "web", "--url", "https://x/mcp"]);
  });
});
