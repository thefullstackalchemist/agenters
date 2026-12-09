import type { AgentAdapter } from "@agenters/core";
import { codexMcp } from "./mcp.js";
import { CODEX_BRAND } from "./brand.js";
import { codexChat } from "./chat.js";
import { listCodexSessions, readCodexTranscript } from "./history.js";
import { codexHooks } from "./hooks.js";
import { codexUsage } from "./usage.js";
import { AGENT_ID } from "./normalize.js";

export * from "./appserver.js";
export * from "./brand.js";
export * from "./chat.js";
export * from "./history.js";
export * from "./hooks.js";
export * from "./normalize.js";
export * from "./usage.js";
export * from "./mcp.js";

/** The Codex plug-in: its chats (live through its hooks), chatting with it through its app-server, and its plan usage. */
export const codexAdapter: AgentAdapter = {
  id: AGENT_ID,
  displayName: "Codex",
  brand: CODEX_BRAND,
  hooks: codexHooks,
  history: { listSessions: () => listCodexSessions(), readTranscript: (id) => readCodexTranscript(id) },
  chat: codexChat,
  usage: codexUsage,
  mcp: codexMcp,
};

export default codexAdapter;
