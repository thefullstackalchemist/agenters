import { describe, expect, it } from "vitest";
import { MCP_NAME_RE } from "../src/mcp.js";

describe("MCP server names", () => {
  it("start with a letter or digit, so they're never taken for a CLI option", () => {
    for (const ok of ["github", "my.server_2", "0x-tools"]) expect(MCP_NAME_RE.test(ok)).toBe(true);
    for (const bad of ["-s", "--help", "--scope", ".hidden", "a b", "", "x".repeat(65)]) expect(MCP_NAME_RE.test(bad)).toBe(false);
  });
});
