export * from "./types.js";
export * from "./adapter.js";
export * from "./redact.js";
export * from "./paths.js";
export * from "./config.js";
export * from "./git.js";
export * from "./json-file.js";
export * from "./store.js";
export * from "./chat.js";
export * from "./shells.js";
export * from "./files.js";
export * from "@agenters/shared";
export * as platform from "./platform/index.js";
export { homeDir, claudeManagedSettingsPath, type SecretStore } from "./platform/index.js";

import path from "node:path";
import { fileURLToPath } from "node:url";
/** Absolute path of the hook script shipped with this package. */
export const BUNDLED_HOOK_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hook", "agenters-hook.cjs");
