/** MCP servers as each agent configures them, for the Settings page. Env and header values are never sent. */
export type McpTransport = "stdio" | "http" | "sse";

export interface McpServer {
  name: string;
  /** Where it's configured, in the agent's own terms (user, project, local). */
  scope: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  /** Names only. */
  envKeys: string[];
  headerKeys: string[];
  enabled: boolean;
  /** Can't be changed from Agenters (e.g. a claude.ai connector, managed in the account). */
  readOnly?: boolean;
  /** Last health check, where the agent reports one (e.g. "Connected", "Needs authentication"). */
  status?: string;
}

/** A server to add. Values here are written to the agent's config and never read back. */
export interface McpServerSpec {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpScope {
  id: string;
  label: string;
  description: string;
  /** Configured per project folder (pick one to see or add these). */
  perProject: boolean;
  /** Listed only: servers here are managed somewhere else (nothing can be added to it). */
  readOnly?: boolean;
}

/** One agent's MCP setup, as the Settings page shows it. */
export interface AgentMcp {
  agent: string;
  displayName: string;
  scopes: McpScope[];
  transports: McpTransport[];
  /** Can set HTTP headers when adding. */
  headers: boolean;
  /** Servers can be turned off without removing them. */
  toggle: boolean;
  servers: McpServer[];
  error?: string;
}

/** Starts with a letter or digit, so a name is never taken for a CLI option (`-s`, `--help`). */
export const MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
