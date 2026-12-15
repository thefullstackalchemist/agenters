import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { claudeServerJson, listClaudeMcp } from "../src/mcp.js";

describe("Claude MCP servers", () => {
  it("lists user, local and project servers with key names only, honouring per-project off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-mcp-"));
    const proj = path.join(dir, "proj");
    fs.mkdirSync(proj);
    const claudeJson = path.join(dir, ".claude.json");
    fs.writeFileSync(claudeJson, JSON.stringify({
      mcpServers: { gh: { type: "stdio", command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "secret" } } },
      projects: { [proj]: { mcpServers: { web: { type: "http", url: "https://x.dev/mcp", headers: { Authorization: "Bearer secret" } } }, disabledMcpServers: ["gh"] } },
    }));
    fs.writeFileSync(path.join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { shared: { command: "node", args: ["s.js"] } } }));

    expect(listClaudeMcp(undefined, claudeJson).map((s) => s.name)).toEqual(["gh"]);
    const all = listClaudeMcp(proj, claudeJson);
    expect(all).toEqual([
      { name: "gh", scope: "user", transport: "stdio", command: "npx", args: ["-y", "gh-mcp"], url: undefined, envKeys: ["GITHUB_TOKEN"], headerKeys: [], enabled: false },
      { name: "web", scope: "local", transport: "http", command: undefined, args: undefined, url: "https://x.dev/mcp", envKeys: [], headerKeys: ["Authorization"], enabled: true },
      { name: "shared", scope: "project", transport: "stdio", command: "node", args: ["s.js"], url: undefined, envKeys: [], headerKeys: [], enabled: true },
    ]);
    expect(JSON.stringify(all)).not.toContain("secret");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("builds the JSON for claude mcp add-json", () => {
    expect(claudeServerJson({ name: "a", transport: "stdio", command: "npx", args: ["-y", "x"], env: { K: "v" } })).toEqual({ type: "stdio", command: "npx", args: ["-y", "x"], env: { K: "v" } });
    expect(claudeServerJson({ name: "b", transport: "http", url: "https://x/mcp", headers: {} })).toEqual({ type: "http", url: "https://x/mcp" });
  });
});

describe("claude.ai connectors", () => {
  it("reads `claude mcp list` lines: name, host only, status", async () => {
    const { claudeAiConnector } = await import("../src/mcp.js");
    expect(claudeAiConnector("claude.ai SHADO: https://shado.example.run.app/mcp/secret-path - ✔ Connected")).toMatchObject({ name: "SHADO", scope: "claude.ai", url: "shado.example.run.app", enabled: true, readOnly: true, status: "Connected" });
    expect(claudeAiConnector("claude.ai Linear: https://mcp.linear.app/mcp - ! Needs authentication")).toMatchObject({ name: "Linear", enabled: false, status: "Needs authentication" });
    expect(claudeAiConnector("gh: npx -y gh-mcp - ✔ Connected")).toBeUndefined();
  });
});

describe("Claude project servers turned off", () => {
  it("reads disabledMcpjsonServers for the folder's .mcp.json servers", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-mcp-"));
    const proj = path.join(dir, "proj");
    fs.mkdirSync(proj);
    const claudeJson = path.join(dir, ".claude.json");
    fs.writeFileSync(claudeJson, JSON.stringify({ projects: { [proj]: { disabledMcpjsonServers: ["off"] } } }));
    fs.writeFileSync(path.join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { off: { command: "a" }, on: { command: "b" } } }));
    expect(listClaudeMcp(proj, claudeJson).map((s) => [s.name, s.enabled])).toEqual([["off", false], ["on", true]]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
