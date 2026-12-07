import type { AgentAdapter } from "@agenters/core";
import claudeCodeAdapter from "@agenters/adapter-claude-code";
import cursorAdapter from "@agenters/adapter-cursor";
import codexAdapter from "@agenters/adapter-codex";

/** Agents that ship with Agenters. Plug-ins from config.plugins are added on top (see loadAdapters). */
export const BUILTIN_ADAPTERS: AgentAdapter[] = [claudeCodeAdapter, cursorAdapter, codexAdapter];
