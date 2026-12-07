/**
 * When an agent needs more than a yes/no: it asks questions (Claude's AskUserQuestion, Codex's request_user_input),
 * presents a plan for approval (Claude's ExitPlanMode), or an MCP server asks for a form or a visit to a URL
 * (elicitation). Adapters turn each into an AgentAsk; the UI shows a card for it and sends back an AskReply.
 */
export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  /** What the answer is keyed by when sent back. */
  id: string;
  header?: string;
  question: string;
  options: AskOption[];
  multiSelect?: boolean;
  /** Offer a free-text answer besides the options (always on when there are no options). */
  allowOther?: boolean;
  /** Hide what's typed (a password, a token). */
  secret?: boolean;
}

export interface AskField {
  key: string;
  label: string;
  description?: string;
  kind: "text" | "number" | "boolean" | "choice" | "choices";
  options?: { value: string; label: string }[];
  required?: boolean;
  default?: string | number | boolean | string[];
}

export type AgentAsk =
  | { kind: "questions"; questions: AskQuestion[] }
  | { kind: "plan"; plan: string }
  | { kind: "form"; source?: string; message: string; fields: AskField[] }
  | { kind: "url"; source?: string; message: string; url: string };

/** How a chat's ask reads in a notification: "<chat> has a question". */
export const ASK_TITLE: Record<AgentAsk["kind"], string> = {
  questions: "has a question",
  plan: "has a plan for you",
  form: "needs some input",
  url: "needs you to open a link",
};

/** The user's answer to an AgentAsk (sent with an "allow"; a "deny" means skip, decline or keep planning). */
export interface AskReply {
  /** questions: chosen labels (or typed text) per question id. */
  answers?: Record<string, string[]>;
  /** form: values per field key. */
  values?: Record<string, string | number | boolean | string[]>;
  /** plan: the mode to continue in once approved (e.g. "acceptEdits"). */
  mode?: string;
}
