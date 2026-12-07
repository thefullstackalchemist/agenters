import { describe, expect, it } from "vitest";
import { parseCursorUsage } from "../src/usage.js";

describe("Cursor usage", () => {
  it("reads grok usage --json", () => {
    const u = parseCursorUsage(JSON.stringify({ status: "ok", plan: "Free", period: null, usedPercent: 13, resetsAt: "2027-01-04T18:01:33Z", payAsYouGo: { mode: "disabled" } }));
    expect(u).toMatchObject({ plan: "Free", limits: [{ label: "Free plan", percent: 13, resets: expect.stringMatching(/^Jan [45] at \d{1,2}:\d{2}[ap]m$/) }] });
    expect(() => parseCursorUsage(JSON.stringify({ status: "error", error: "Not signed in" }))).toThrow("Not signed in");
  });
});
