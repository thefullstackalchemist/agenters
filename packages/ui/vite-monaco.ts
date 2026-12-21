/**
 * `virtual:monaco-core`: Monaco's editor with all its editor features and syntax colouring for every language,
 * but without the TypeScript/CSS/HTML/JSON language services (they'd type-check files against a project they
 * can't see and need their own workers) or the LSP client. Built from Monaco's own entry file, so it follows
 * new Monaco versions. Bundled with the app: never loaded from a CDN.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

const ID = "virtual:monaco-core";

export function monacoCore(): Plugin {
  return {
    name: "monaco-core",
    resolveId: (id) => (id === ID ? `\0${ID}` : undefined),
    load(id) {
      if (id !== `\0${ID}`) return;
      const dir = path.dirname(createRequire(import.meta.url).resolve("monaco-editor/editor/editor.main.js"));
      const main = fs.readFileSync(path.join(dir, "editor.main.js"), "utf8");
      const abs = (spec: string) => JSON.stringify(path.join(dir, spec).split(path.sep).join("/"));
      const imports = [...main.matchAll(/^import '([^']+)';$/gm)].map((m) => m[1]!).filter((s) => !/languages\/features\/|monaco-lsp-client/.test(s));
      return [...imports.map((s) => `import ${abs(s)};`), `export * from ${abs("./editor.api.js")};`].join("\n");
    },
  };
}
