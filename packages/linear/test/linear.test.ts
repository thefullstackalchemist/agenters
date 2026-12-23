import { describe, expect, it, vi } from "vitest";
import { LinearClient } from "../src/index.js";

describe("LinearClient", () => {
  it("sends the key as is and maps issues", async () => {
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).authorization).toBe("lin_api_x");
      const body = JSON.parse(String(init.body));
      expect(body.variables.filter).toEqual({ team: { id: { eq: "t1" } }, or: [{ title: { containsIgnoreCase: "ENG-12" } }, { team: { key: { eq: "ENG" } }, number: { eq: 12 } }] });
      return new Response(JSON.stringify({ data: { issues: { nodes: [{ id: "i", identifier: "ENG-12", title: "T", labels: { nodes: [{ name: "bug" }] }, state: { id: "s", name: "Todo", type: "unstarted" } }], pageInfo: { hasNextPage: true, endCursor: "c" } } } }));
    });
    const page = await new LinearClient("lin_api_x", fetchFn as unknown as typeof fetch).issues({ teamId: "t1", q: "ENG-12" });
    expect(page).toEqual({ tickets: [{ id: "i", identifier: "ENG-12", title: "T", description: undefined, url: undefined, priority: undefined, priorityLabel: undefined, branchName: undefined, updatedAt: undefined, state: { id: "s", name: "Todo", type: "unstarted" }, labels: ["bug"], project: undefined, assignee: undefined }], next: "c" });
  });

  it("tells a refused key apart", async () => {
    const fetchFn = async () => new Response(JSON.stringify({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 400 });
    await expect(new LinearClient("bad", fetchFn as unknown as typeof fetch).viewer()).rejects.toMatchObject({ auth: true });
  });
});
