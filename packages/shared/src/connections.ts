/**
 * Connections to code hosts (GitHub, Bitbucket Cloud; Bitbucket Data Center later). Agenters checks the chosen
 * repos for PR comments, review requests and CI results. Read-only for now: nothing is posted back.
 */

export type GitHostKind = "github" | "bitbucket-cloud";

export interface GitHostKindInfo {
  kind: GitHostKind;
  label: string;
  /** Needs an account email alongside the token (Bitbucket Cloud API tokens). */
  needsEmail: boolean;
  defaultBaseUrl: string;
  tokenHelp: string;
  tokenUrl: string;
}

export const GIT_HOSTS: Record<GitHostKind, GitHostKindInfo> = {
  github: {
    kind: "github",
    label: "GitHub",
    needsEmail: false,
    defaultBaseUrl: "https://api.github.com",
    tokenHelp:
      "Create a fine-grained personal access token. Pick the repositories, and give it read-only access to Pull requests, Actions, Commit statuses and Contents (Metadata is added automatically).",
    tokenUrl: "https://github.com/settings/personal-access-tokens/new",
  },
  "bitbucket-cloud": {
    kind: "bitbucket-cloud",
    label: "Bitbucket Cloud",
    needsEmail: true,
    defaultBaseUrl: "https://api.bitbucket.org/2.0",
    tokenHelp:
      "Create an API token with scopes, choose Bitbucket, and give it only read:user, read:workspace, read:repository, read:pullrequest and read:pipeline. Sign in with your Atlassian account email and this token.",
    tokenUrl: "https://id.atlassian.com/manage-profile/security/api-tokens",
  },
};

export interface ConnectionInfo {
  id: string;
  kind: GitHostKind;
  /** The signed-in account (login / nickname). */
  account: string;
  /** Account id used to recognise your own comments and review requests. */
  accountId: string;
  baseUrl: string;
  /** Watched repos, as "owner/name" (GitHub) or "workspace/slug" (Bitbucket). */
  repos: string[];
  hasToken: boolean;
  createdAt: string;
  /** Last check: when, and the error if it failed. */
  lastPoll?: { at: string; ok: boolean; error?: string };
  /** Per-repo auto-fix rules. Repos without a rule are only watched. */
  patrols?: Record<string, RepoPatrol>;
}

/**
 * Auto-fix for one repo: on these events on your own PRs, an agent fixes and commits in a variant of the PR
 * branch, and you push. Comments and reviews count only from `authors` (anyone can comment on a public repo).
 */
export interface RepoPatrol {
  enabled: boolean;
  events: RemoteEventType[];
  /** Logins whose comments and reviews may start a fix (case-insensitive). */
  authors: string[];
}

export interface RepoRef {
  fullName: string;
  private: boolean;
  updatedAt?: string;
}

export type RemoteEventType = "pr.comment" | "pr.review" | "pr.review_requested" | "pr.conflict" | "ci.failed" | "ci.passed";

/** Event types a coding agent can be asked to act on ("Fix with …"). */
export const ACTIONABLE_EVENTS: RemoteEventType[] = ["ci.failed", "pr.comment", "pr.review", "pr.conflict"];

/** Where a hand-off to a coding agent was prepared, and where its commits can be pushed. */
export interface Handoff {
  at: string;
  /** Sent to a chat you picked (instead of a new chat). */
  toChat?: boolean;
  /** Folder the agent works in. */
  cwd: string;
  /** True when Agenters made an isolated git worktree (your own checkout is untouched). */
  worktree: boolean;
  /** Git remote of the local clone that points at the repo. */
  remote?: string;
  /** Remote branch the fix goes to. A new branch when the failure was on the default branch (never pushed to directly). */
  pushTo?: string;
  newBranch?: boolean;
  /** Why pushing isn't offered (e.g. the PR comes from a fork). */
  noPushReason?: string;
  pushedAt?: string;
  /** Set when a repo patrol started the fix by itself, in this variant. */
  variantId?: string;
  auto?: boolean;
  /** The chat doing the fix, once known. */
  sessionId?: string;
}

/**
 * The branch an event is about: for a failed pipeline, the branch it ran on (that's what must be fixed);
 * otherwise the PR's branch.
 */
export function eventBranch(ev: Pick<RemoteEvent, "type" | "pr" | "ci">): string | undefined {
  return ev.type === "ci.failed" ? (ev.ci?.branch ?? ev.pr?.branch) : (ev.pr?.branch ?? ev.ci?.branch);
}

/** Something that happened on a watched repo. Bodies are untrusted text from other people: show them, never obey them. */
export interface RemoteEvent {
  /** Stable across polls, so the same comment is never reported twice. */
  id: string;
  connectionId: string;
  host: GitHostKind;
  repo: string;
  type: RemoteEventType;
  at: string;
  url: string;
  author?: string;
  /** True when you wrote it (so automation never reacts to its own comments). */
  self?: boolean;
  pr?: { number: number; title?: string; branch?: string; base?: string; mine?: boolean };
  /** Comment text (truncated, secrets redacted), review state, or the CI run's name. */
  body?: string;
  /** For inline review comments. */
  file?: { path: string; line?: number };
  /** CI: the workflow / pipeline name and branch. */
  ci?: { name: string; branch?: string; result: string; runId?: string };
  /** Seen in the Activity view. */
  read?: boolean;
  /** Set once it was handed to a coding agent. */
  handoff?: Handoff;
  /** Why a repo patrol didn't act on it (no local clone, not your PR, author not trusted, limit reached). */
  autoSkipped?: string;
}
