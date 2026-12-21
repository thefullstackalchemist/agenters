// Bundles main + daemon, runs electron-builder, then ALWAYS restores better-sqlite3 for system Node.
// electron-builder rebuilds the native module in the (hoisted) workspace node_modules for Electron's
// ABI; without this step the CLI, daemon and tests would crash under plain Node afterwards.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" }).status ?? 1;

// Always bundle first: packaging an old dist/main.mjs + daemon.mjs ships a stale daemon behind a new UI (1.5.3).
if (run("node", ["scripts/bundle.mjs"], path.resolve(here, ".."))) process.exit(1);

const status = run("npx", ["electron-builder", "--config", "electron-builder.config.cjs", ...process.argv.slice(2)], path.resolve(here, ".."));
console.log("\nRestoring better-sqlite3 for Node…");
// `pnpm rebuild` skips packages it considers built, so call prebuild-install directly (node-gyp as fallback).
const sqliteDir = path.dirname(createRequire(import.meta.url).resolve("better-sqlite3/package.json"));
let restored = run("npx", ["prebuild-install"], sqliteDir);
if (restored) restored = run("npx", ["node-gyp", "rebuild", "--release"], sqliteDir);
console.log(restored ? "Could not restore better-sqlite3; run: pnpm install --force" : "better-sqlite3 restored for Node.");
process.exit(status || restored);
