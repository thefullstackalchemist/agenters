import { describe, expect, it } from "vitest";
import { formatBytes, gutterMarks, inFolder, parentsOf, rowState, touches } from "../src/files/model";

describe("Files tab marks", () => {
  const files = { "src/a.ts": "M", "new/": "?", "README.md": "U" } as const;

  it("marks files by their own state, and files inside an untracked folder as untracked", () => {
    expect(rowState("src/a.ts", "file", files)).toBe("M");
    expect(rowState("new/deep/x.ts", "file", files)).toBe("?");
    expect(rowState("README.md", "file", files)).toBe("U");
    expect(rowState("src/b.ts", "file", files)).toBeUndefined();
  });

  it("marks folders with changes inside, and untracked folders", () => {
    expect(rowState("src", "dir", files)).toBe("•");
    expect(rowState("new", "dir", files)).toBe("?");
    expect(rowState("sr", "dir", files)).toBeUndefined(); // a prefix of a name isn't a parent
  });

  it("lines repo paths up with the folder", () => {
    expect(inFolder(["app/src/a.ts", "other/x.ts", "app/b.ts"], { prefix: "app/" })).toEqual(["src/a.ts", "b.ts"]);
    expect(inFolder(["a.ts"], null)).toEqual(["a.ts"]);
  });

  it("knows a folder's parents and what's touched inside it", () => {
    expect(parentsOf("a/b/c.ts")).toEqual(["a", "a/b"]);
    expect(parentsOf("c.ts")).toEqual([]);
    const set = new Set(["a/b/c.ts"]);
    expect([touches("a", "dir", set), touches("a/b/c.ts", "file", set), touches("a/bc", "dir", set)]).toEqual([true, true, false]);
    expect([formatBytes(900), formatBytes(2048), formatBytes(3 * 1024 * 1024)]).toEqual(["900 B", "2.0 KB", "3.0 MB"]);
  });
});

describe("gutter marks", () => {
  it("marks added, modified and removed lines against the base", () => {
    const before = "a\nb\nc\nd\ne";
    expect(gutterMarks(before, before)).toEqual([]);
    expect(gutterMarks(before, "a\nB\nc\nd\ne")).toEqual([{ line: 2, kind: "mod" }]);
    expect(gutterMarks(before, "a\nb\nnew1\nnew2\nc\nd\ne")).toEqual([{ line: 3, kind: "add" }, { line: 4, kind: "add" }]);
    expect(gutterMarks(before, "a\nb\ne")).toEqual([{ line: 2, kind: "del" }]);
    expect(gutterMarks(before, "a\nX\nY\nd\ne")).toEqual([{ line: 2, kind: "mod" }, { line: 3, kind: "mod" }]);
    expect(gutterMarks(before, "a\nX\nY\nZ\nc\nd\ne")).toEqual([{ line: 2, kind: "mod" }, { line: 3, kind: "add" }, { line: 4, kind: "add" }]);
    expect(gutterMarks("", "x\ny")).toEqual([{ line: 1, kind: "add" }, { line: 2, kind: "add" }]);
  });
});
