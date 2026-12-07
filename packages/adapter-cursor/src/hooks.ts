/**
 * Cursor runs Claude Code's hooks: the Cursor app (with its own event names, e.g. beforeSubmitPrompt) and its
 * CLI (Grok Build, with Claude's names). So Agenters' one entry in ~/.claude/settings.json covers Cursor too;
 * the hook script tells Cursor's events apart. A second entry in ~/.cursor/hooks.json would report every
 * event twice, so none is added.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HooksCapability } from "@agenters/core";
import { claudeHooks } from "@agenters/adapter-claude-code";
import { normalizeCursorEvent } from "./normalize.js";

export const cursorHooks: HooksCapability = {
  location: (configDir) => claudeHooks.location!(configDir),
  present: () => fs.existsSync(path.join(os.homedir(), ".cursor")) || fs.existsSync(path.join(os.homedir(), ".grok")),
  installHooks: (opts) => claudeHooks.installHooks(opts),
  uninstall: (opts) => claudeHooks.uninstall(opts),
  isInstalled: (configDir) => claudeHooks.isInstalled(configDir),
  normalize: normalizeCursorEvent,
};
