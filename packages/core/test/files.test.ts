import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listProjectFiles, matchFiles } from "../src/index.js";

describe("@ file mentions", () => {
  const files = ["README.md", "src/chat/Composer.tsx", "src/chat/ChatView.tsx", "src/compose.ts", "docs/chat.md", "test/composer.test.ts"];

  it("ranks names starting with the query, then containing it, then the path; offers folders", () => {
    expect(matchFiles(files, "compo")).toEqual(["src/compose.ts", "src/chat/Composer.tsx", "test/composer.test.ts"]);
    expect(matchFiles(files, "chat").slice(0, 3)).toEqual(["src/chat/", "docs/chat.md", "src/chat/ChatView.tsx"]);
    expect(matchFiles(files, "")).toEqual(["README.md"]);
    expect(matchFiles(files, "zzz")).toEqual([]);
  });

  it("walks a folder that isn't a repo, skipping dependencies and hidden folders", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "files-"));
    for (const f of ["a.ts", "src/b.ts", "node_modules/x/c.js", ".hidden/d.ts"]) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), "");
    }
    expect(listProjectFiles(dir, 0).sort()).toEqual(["a.ts", "src/b.ts"]);
    fs.rmSync(dir, { recursive: true });
  });
});
