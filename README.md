# Agenters

An open-source, local-only control plane for AI coding agent sessions.

Agenters records every **Claude Code** session through hooks into a local SQLite database, imports your past sessions, and lets you **talk to Claude from Agenters instead of the terminal**. It runs as a local web UI or a macOS menu-bar app with a notch island. Agents are plug-ins (Claude Code, Cursor and Codex are built in; others can be added), and nothing leaves your machine: no cloud, no telemetry, no accounts.

- **Chat**: open any session and keep talking. Replies stream in, tool calls show as collapsible cards, and permission prompts appear inline as **Approve / Deny**. No `claude --resume`, no new terminal.
- **Projects bar**: every folder you've used Claude in (grouped by git root), as filters at the top.
- **All your chats**: sessions from before Agenters was installed are imported from Claude Code's own history.
- **Live terminal chats**: sessions open in a terminal are marked live and can be watched. **Continue here** closes the terminal copy (after you confirm) and carries on in Agenters.
- **Changes**: every file edit in a session, grouped by file, as diffs.
- **Context**: memory files (CLAUDE.md, auto-memory), the session's temporary files, and folder access.
- **Notch island** (macOS): a small black island around the notch shows what's running, expands with Approve / Deny when Claude needs permission, and tells you when a chat finishes.
- **Session list**: name, agent, folder, git branch, status, last activity.
- **Audit timeline**: prompts, tool calls, file edits, subagents, permission prompts, decisions.
- **Access view**: working directory, extra directories, permission rules, MCP servers, env var **names**.
- **Search** across all sessions (names, folders, branches, prompts, commands, file paths).
- **Menu-bar app**: notifications with **Approve / Deny / Open** for Claude Code permission prompts.
- **Themes**: light and dark, following your OS setting by default, with a System / Light / Dark switch in the top bar.

## Screenshots

**Chat with any agent from Agenters.** Claude Code, Codex and Cursor chats in one list, grouped by project. Tool calls fold into steps; the `/` and mode buttons sit in the chat's left column.

![A Cursor chat in Agenters, with the chat list grouped by project](docs/screenshots/chat.png)

**Start a chat in a variant.** A separate copy of the project on its own branch, so several chats can work in parallel without touching your checkout.

![The New chat screen with "Run in a new variant" and a branch to start from](docs/screenshots/new-chat-variant.png)

**See everything at once.** The graph shows your projects, their chats by agent, and the subagents they started.

![The graph of projects, chats and subagents](docs/screenshots/graph.png)

**Activity from your repos.** Pipeline results and other events from connected GitHub repos, in one feed.

![The Activity feed showing two passed pipelines](docs/screenshots/activity.png)

## Quickstart

Requires Node 22+ and pnpm 9.

```sh
pnpm install
pnpm build                       # core, daemon, cli, ui
pnpm agenters init               # installs hooks into ~/.claude/settings.json (backs it up first)
pnpm agenters start --detach     # daemon on 127.0.0.1
pnpm agenters open               # opens the UI
```

Start a new Claude Code session and it shows up live. Other commands:

```sh
pnpm agenters status             # config, hook install state, daemon health
pnpm agenters stop
pnpm agenters url                # UI link with your local token
pnpm agenters approvals on|off   # let the desktop app answer permission prompts
pnpm agenters uninstall          # removes only Agenters' hook entries
```

(After `npm link packages/cli` or a global install, drop the `pnpm` prefix.)

### Menu-bar app (macOS)

```sh
pnpm desktop:dev                 # run the Electron app against your workspace
pnpm desktop:dist                # build release/Agenters-<version>-{arm64,x64}.dmg
```

The app attaches to a daemon that is already running (e.g. one started from the CLI), or starts its own. Tray menu items:

- Open Agenters
- Pending approvals, each with Approve / Deny / Open
- **Install Claude Code hooks…**: uses the app's bundled runtime, so Node does not need to be installed
- **Answer permission prompts from notifications**
- **Launch at login**

The daemon also runs fine without the app: `agenters start`.

## Scouts and settings

**Scouts** are read-only specialists for a project: MongoDB, Datadog, Elastic, or any MCP server. Each
conversation starts fresh. See [docs/SCOUTS.md](docs/SCOUTS.md).

**Connections** watch GitHub and Bitbucket Cloud repos for PR comments, reviews and pipeline results
(read-only), shown under **Activity**. See [docs/CONNECTIONS.md](docs/CONNECTIONS.md).

**Variants** let several chats work on the same repo in parallel: each runs in an instant, perishable copy
of the project on its own branch, listed under the original project. Converge brings the branch back and
deletes the copy. See [docs/VARIANTS.md](docs/VARIANTS.md).

**Settings → Harness model** configures the model that will orchestrate automation: Ollama (local) or
OpenRouter (cloud, explicit opt-in). API keys are stored in the macOS Keychain.

## Claude Code hook events used

All names and fields come from the [Claude Code hooks reference](https://code.claude.com/docs/en/hooks) and the [settings](https://code.claude.com/docs/en/settings) / [MCP](https://code.claude.com/docs/en/mcp) docs, read on 2026-12-02 against Claude Code 2.1.334. The list lives in `packages/adapter-claude-code/src/events.ts`.

| Event | Recorded as | Fields used |
|---|---|---|
| `SessionStart` | `session.start` | `source` (`startup`/`resume`/`clear`/`compact`/`fork`), `model`, `session_title` |
| `SessionEnd` | `session.end` | `reason` |
| `UserPromptSubmit` | `prompt` | `prompt`, `session_title` |
| `PostToolUse` | `tool.call`, or `file.edit` for `Edit`/`Write`/`MultiEdit`/`NotebookEdit` | `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, `mcp_server` |
| `PostToolUseFailure` | `tool.failed` | `tool_name`, `tool_input`, `error`, `is_interrupt` |
| `PermissionRequest` | `permission.request` (the only **synchronous** hook) | `tool_name`, `tool_input`, `permission_suggestions` |
| `PermissionDenied` | `permission.denied` | `tool_name`, `tool_input`, `reason` |
| `Notification` | `notification` | `notification_type`, `message`, `title` |
| `SubagentStart` | `subagent.start` + child session row | `agent_id`, `agent_type` |
| `SubagentStop` | `subagent.stop` + child row ended | `agent_id`, `agent_type`, `agent_transcript_path` |
| `Stop` | `stop` | (none) |
| `PostCompact` | `compact` | `trigger` |
| `InstructionsLoaded` | `memory.loaded` | `file_path`, `memory_type`, `load_reason` |

Common fields used on every event: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, plus `agent_id` / `agent_type` when a hook fires inside a subagent.

`PreToolUse` is deliberately **not** installed. `PostToolUse` and `PostToolUseFailure` already cover every executed call, and leaving it out avoids one more process per tool call.

## How it works

```
Claude Code ──hook (Node, async, fail-open)──▶ daemon 127.0.0.1:<port> + token ──▶ SQLite
                                                   │
                         UI (Vite/React) ◀── GET /api/* + SSE /api/stream ──▶ menu-bar app
```

| Package | Role |
|---|---|
| `packages/core` | Types, `AgentAdapter` interface, `ClaudeCodeAdapter`, redaction, SQLite store, config/paths, hook script. `core/src/platform/` is the **only** place with OS-specific code. |
| `packages/daemon` | `node:http` server: `POST /events`, `GET /api/*`, SSE stream, approvals; serves the UI build. |
| `packages/cli` | The `agenters` command. |
| `packages/ui` | Vite + React UI. Nunito is bundled locally (SIL OFL, see `packages/ui/src/assets/fonts/OFL.txt`); nothing loads from a CDN. |
| `packages/desktop` | Electron menu-bar app, notifications, login item, electron-builder config. |

### Adapters (plug-ins)

Each agent is an `AgentAdapter` with optional capabilities: `hooks`, `access`, `history`, `live`, `chat`, `context`, `usage`. The UI only shows a feature for a session when its adapter provides it. Claude Code, Cursor and Codex ship as `@agenters/adapter-claude-code`, `@agenters/adapter-cursor` and `@agenters/adapter-codex`; other agents are loaded from `plugins` in `~/.agenters/config.json`. See [docs/PLUGINS.md](docs/PLUGINS.md) for how to write one.

### Chatting from Agenters

Agenters runs Claude Code headless (`claude -p --input-format stream-json --output-format stream-json --resume <id>`) in the session's folder, with your normal login, settings, hooks and MCP servers. One process serves the whole conversation and closes after 15 minutes idle. Permission prompts in these runs go to the Agenters UI (and the notch island) and wait up to ~10 minutes for your answer.

- **Billing**: if `ANTHROPIC_API_KEY` is set in the daemon's environment, Claude Code bills that key instead of your subscription, the same as in a terminal.
- **One place at a time**: Claude Code warns against resuming a session from two processes. A chat that is open in a terminal is read-only in Agenters until you use **Continue here**, which stops the terminal process (only processes listed in Claude Code's own session registry).
- **Undocumented formats**: history import reads transcripts under `~/.claude/projects/` and live detection reads `~/.claude/sessions/*.json`. These are Claude Code internals, so parsing is tolerant and a format change degrades to "no history" rather than errors.

### Hooks never get in Claude Code's way

- Every hook except `PermissionRequest` is installed with `"async": true`, so Claude Code doesn't wait for it.
- The hook script (`packages/core/hook/agenters-hook.cjs`) has no dependencies. It always exits 0, has a hard time limit (2.5s), and prints nothing unless the user explicitly approved or denied. If the daemon is down, the request fails in milliseconds and Claude Code carries on. Tests cover this.
- **Approvals are opt-in.** The daemon holds a `PermissionRequest` only when approvals are on **and** the desktop app is connected, and only for `approvals.timeoutSec` (default 25s). Otherwise it answers immediately with no decision, and Claude Code shows its own prompt. While approvals are on, the terminal prompt appears only after the timeout passes. Disconnecting the app or turning approvals off releases anything pending.

### Sessions

- One row per Claude Code `session_id` (`claude-code:<id>`). A new or `/clear`ed session gets a new row. When a session starts from `/clear` or a fork, `forked_from` links it to the most recent session in the same folder. This is a best guess, since the payload doesn't name the previous session.
- Subagents get their own rows (`…/agent:<agent_id>`) linked by `parent_session_id`. Tool calls made inside a subagent attach to the subagent's row.
- **Names are never overwritten.** A session's name is set once, from `session_title` or the first prompt. After that it changes only through **Rename** in the UI, which is logged as a `session.renamed` event.
- Async hooks can arrive out of order, so a late event never revives an ended session. Only a new start or prompt (a resume) does that.

### Schema

```
sessions (id, agent, external_id, kind, name, cwd, git_branch, started_at, last_seen, status,
          forked_from, parent_session_id, transcript_path, agent_type)
events   (id, session_id, ts, type, tool, summary, payload_json)
access   (session_id, kind: dir|mcp|permission_rule|env, value, source, detail, first_seen)
```

Paths are stored with forward slashes on every OS.

### Access view

Collected from Claude Code's config when a session starts or changes folder:

- **Settings files**: managed, `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`. Agenters reads `permissions.allow/ask/deny`, `defaultMode`, `additionalDirectories`, and `env` (names only).
- **MCP servers**: user and local scope from `~/.claude.json`, project scope from `.mcp.json`. For each server it stores the name, the transport, and only the URL *origin* or command basename. The names of the server's env vars are stored, but never their values or headers.
- **From events**: MCP servers the session actually called, and directories suggested in permission prompts (labelled "suggested, not granted").

### Privacy and security

- The daemon binds to **127.0.0.1 only**. Every API call needs the random token in `~/.agenters/config.json` (file mode 0600). Requests with any other `Host` header are rejected, which guards against DNS rebinding.
- The UI receives the token in the URL *fragment*, which is never sent to a server, then keeps it in `sessionStorage`.
- **Redaction runs before anything is written.** It redacts:
  - Values under secret-looking keys (`password`, `token`, `apiKey`, `Authorization`, …).
  - Known token formats: Anthropic, OpenAI, GitHub, GitLab, AWS, Slack, Google, Stripe, npm, JWT, PEM private keys, Bearer/Basic credentials, `user:pass@` URLs.
  - `NAME=value` / `"name": "value"` / `--password x` assignments whose name looks secret.

  Strings over 20k characters are truncated. False positives are accepted; leaks are not. Tests: `packages/core/test/redact.test.ts`.

### Where things live

| What | Where |
|---|---|
| Config + token, hook script, settings backups | `~/.agenters/` (`config.json`, `hooks/`, `backups/`) |
| Database | env-paths data dir, e.g. `~/Library/Application Support/agenters/agenters.db` |
| Logs | env-paths log dir, e.g. `~/Library/Logs/agenters/` |

`AGENTERS_HOME` moves everything into one folder (handy for testing). `CLAUDE_CONFIG_DIR` is respected.

## Building a signed .dmg

`pnpm desktop:dist` builds `packages/desktop/release/Agenters-<version>-{arm64,x64}.dmg`.

**Unsigned dev build:**

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm desktop:dist
```

On first launch, macOS Gatekeeper will ask you to right-click → Open.

**Signed and notarized build:** set these environment variables, then run `pnpm desktop:dist`.

| Variable | Purpose |
|---|---|
| `CSC_LINK` | Developer ID Application certificate (.p12): a path, or base64 |
| `CSC_KEY_PASSWORD` | Password for that certificate |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Notarization with an Apple ID |
| **or** `APPLE_API_KEY` (path to .p8), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_TEAM_ID` | Notarization with an App Store Connect API key |

Notarization turns on automatically when `APPLE_TEAM_ID` is set together with either credential set (see `packages/desktop/electron-builder.config.cjs`). The build uses the hardened runtime, with the entitlements in `packages/desktop/build/entitlements.mac.plist`.

On macOS, the Approve / Deny buttons need **Alert**-style notifications. The app requests that style, but users can change it in System Settings → Notifications → Agenters. Signed builds handle notification actions most reliably.

`electron-builder` rebuilds `better-sqlite3` for Electron in the shared workspace `node_modules`. The dist script (`packages/desktop/scripts/dist.mjs`) restores the Node build afterwards, so the CLI and tests keep working.

## Cross-platform status

macOS is the target today, and Windows comes next. The groundwork is in place:

- All OS-specific code is confined to `packages/core/src/platform/`.
- Locations come from `os.homedir()` and `env-paths`, and paths are joined with `path.join`.
- The hook is a Node script, not a shell script.
- CI (`.github/workflows/ci.yml`) runs build, typecheck and tests on `macos-latest` and `windows-latest` (Node 22 and 24). Windows jobs are allowed to fail for now.

Known Windows gaps:

- Env-prefixed hook commands (used by the packaged app's runtime) aren't supported, so on Windows install hooks with `agenters init`, which uses `node`.
- There's no Windows installer yet.

## Development

```sh
pnpm test         # vitest: adapter normalize, redaction, settings merge, store, hook fail-open, daemon
pnpm typecheck
pnpm dev:ui       # Vite dev server proxying /api to the daemon on :47821
```

## Known limitations

- The Changes tab shows what Claude sent to Edit / Write; manual edits and shell commands that modify files (`sed`, `git checkout`) aren't diffed.
- Temporary files show only for sessions recorded through hooks (Claude Code reports the scratchpad there).
- The notch island infers the notch from the menu-bar height; on Macs without a notch it shows as a pill under the menu bar.
- `forked_from` for `/clear` and fork is a same-folder, 15-minute heuristic.
- In headless `claude -p` runs, the async `Stop` hook may not be delivered before the process exits. Interactive sessions are unaffected.

## Contributing

Pull requests are welcome; `main` only changes through reviewed PRs. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

MIT. Nunito font: SIL Open Font License 1.1.
Logo: based on "Hub" by WEBTECHOPS LLP from the [Noun Project](https://thenounproject.com), CC BY 3.0 (see `packages/ui/public/licenses/hub-icon.txt`).
