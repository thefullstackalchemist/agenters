import { describe, expect, it } from "vitest";
import { grokAddArgs, grokMcpServer } from "../src/mcp.js";

describe("Cursor (grok) MCP servers", () => {
  it("reads grok mcp list --json without secret values", () => {
    expect(grokMcpServer({ command: "npx", args: ["-y", "x"], env: { API_KEY: "secret" }, enabled: true, name: "demo", scope: "project" })).toEqual({
      name: "demo", scope: "project", transport: "stdio", command: "npx", args: ["-y", "x"], url: undefined, envKeys: ["API_KEY"], headerKeys: [], enabled: true,
    });
    expect(grokMcpServer({ url: "https://x/mcp", headers: { Authorization: "Bearer s" }, enabled: false, name: "web", scope: "user" })).toMatchObject({ transport: "http", headerKeys: ["Authorization"], enabled: false });
  });

  it("builds grok mcp add arguments: options, name, command, then the server's own args after --", () => {
    expect(grokAddArgs({ name: "demo", transport: "stdio", command: "npx", args: ["-y", "x"], env: { K: "v" } }, "user")).toEqual(["mcp", "add", "--scope", "user", "--transport", "stdio", "--env", "K=v", "demo", "npx", "--", "-y", "x"]);
    expect(grokAddArgs({ name: "web", transport: "http", url: "https://x/mcp", headers: { Authorization: "Bearer s" } }, "project")).toEqual(["mcp", "add", "--scope", "project", "--transport", "http", "--header", "Authorization: Bearer s", "web", "https://x/mcp"]);
  });
});
