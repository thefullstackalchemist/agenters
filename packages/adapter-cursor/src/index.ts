import type { AgentAdapter } from "@agenters/core";
import { cursorMcp } from "./mcp.js";
import { CURSOR_BRAND } from "./brand.js";
import { cursorChat } from "./chat.js";
import { listCursorSessions, readCursorTranscript } from "./history.js";
import { cursorHooks } from "./hooks.js";
import { cursorUsage } from "./usage.js";
import { AGENT_ID } from "./normalize.js";

export * from "./brand.js";
export * from "./chat.js";
export * from "./history.js";
export * from "./hooks.js";
export * from "./normalize.js";
export * from "./usage.js";
export * from "./mcp.js";

/** The Cursor plug-in: its agent chats (live through its hooks), and chatting with it through its CLI. */
export const cursorAdapter: AgentAdapter = {
  id: AGENT_ID,
  displayName: "Cursor",
  brand: CURSOR_BRAND,
  hooks: cursorHooks,
  history: { listSessions: () => listCursorSessions(), readTranscript: (id) => readCursorTranscript(id) },
  chat: cursorChat,
  usage: cursorUsage,
  mcp: cursorMcp,
};

export default cursorAdapter;
