# Dione maintainer and debugging guide

Use this document to locate the code behind a feature, follow requests across the browser and server, and preserve project invariants while debugging or making changes. It describes the repository as it exists now. Source files and `skills/README.md` are authoritative if a path or behavior changes.

## 1. Product and runtime at a glance

Dione is a self-hosted Next.js app. It provides a browser chat workspace, account sign-in, per-user settings, persistent chat history, five work modes, model tools, Python skills, image and web search, voice, role-play characters, chess, media playback, file workspaces, and an optional host PC bridge. It does not bundle an AI model. Users configure an OpenAI-compatible chat endpoint and may configure separate endpoints for other providers.

The Next app serves both the UI and server route handlers. Most feature requests follow this path:

```text
browser component
  -> components/chat/ai.ts or a focused settings/feature client
  -> app/api/<feature>/route.ts
  -> auth + validation + user-scoped settings/data
  -> lib/ implementation (AI, persistence, file, provider, or skill bridge)
  -> JSON response or typed chat stream
  -> browser state + component renderer
```

Keep the request and response contract consistent across every step. A correct server change is incomplete if the client parser or renderer still expects the old shape.

## 2. Chat request and streaming flow

1. `app/page.tsx` mounts `components/chat/ChatWorkspace.tsx`.
2. `ChatWorkspace` loads `/api/auth/me`, `/api/chat`, `/api/settings`, and RP characters, then owns the selected conversation, mode, messages, uploads, chat activity, and artifacts.
3. `components/chat/ai.ts` sends chat requests and parses Server-Sent Events (SSE) whose `data:` field contains a JSON event. Its event type comes from `interface/chat.ts`.
4. `app/api/chat/route.ts` validates the request, authenticates, scopes conversation access to the user, persists the incoming message, and hands normal turns to `lib/ai/brain.ts`. The same route also handles chess actions.
5. `lib/ai/brain.ts` loads user settings and scoped context, builds system and mode instructions, optionally asks `lib/ai/decision.ts` to choose capabilities (intent, confidence, web/image/video search, subagents, sandbox build, files, git, and whether the user is asking about an image attached to this message), calls the configured chat-completions endpoint, executes tools, and continues the model/tool loop.
6. Server events include task state, status/progress, tool start/result, vision action, permission request, skill artifact, message saved (the persisted row id for edit/branch), subagent plan/spawn/status/message/done/error, done, and error. `ChatWorkspace` and components such as `InlineWorkerCrew`, `MessageBubble`, `SkillArtifacts`, `VisionGallery`, and `PermissionCard` render the results. The `ui_control` event (from the model tool in `lib/ai/ui-control.ts`) switches the latest gallery's layout, loads more or fresh results, or opens the workspace on a tab; galleries listen for a `dione:gallery-control` window event keyed by search id, and a layout switch made during a turn is saved as a `<hina-gallery layout=…>` tag so it survives a refresh. Gallery layouts are hero, row, grid, carousel, masonry, and compare (2-3 labelled images side by side), with an inline layout switcher and a "Fresh" button.
7. The route mirrors each reply's tool steps, web results, and subagent runs into `chat_messages.meta_json` (`lib/ai/message-meta.ts`), including interrupted replies, so a reload shows the same state. `lib/ai/chat-history.ts` rebuilds browser messages for `GET /api/chat` and `POST /api/chat/branch`. Edit and regenerate delete by message row id (`/api/chat/truncate` with `fromMessageId`); "Branch & Send" copies earlier messages into a new conversation.
8. In coding, agentic, and live modes the model can call `delegate_subagents`. `lib/ai/agents/orchestrator.ts` runs researcher, coder, ui-builder, and verifier subagents in parallel (bounded steps, timeouts, read-only tool allowlists set in `brain.ts`), then any critic over their JSON results. Up to two run at once to reduce provider pressure. Each subagent emits spawn (with its step budget), status (current step, the tool it is running, rate-limit backoff, and fallback-model switches), Dione↔agent handoff messages, and done (with flagged issues and confidence) or error events; `lib/ai/agents/runs.ts` reduces them identically on the server and in the browser. `components/chat/InlineWorkerCrew.tsx` draws them inside the reply as a worker stage: the floating Dione becomes the parent hub, spawns one lane per worker, and narrates each worker from its live step, tool, and progress. A finished worker hands its result back to her. The same component shows the tools Dione runs herself as live rows that collapse into a work log. While she is in the stage, a pill in the corner jumps back to her. Chat has no second ask panel; clicking her opens `BuddyNowPanel` (Stop, Jump, one-tap fixes). The ask panel stays on Settings and the other helper pages. Model calls use bounded retries and continue on the `fallbackModel` setting when the primary model remains unavailable.
9. GitHub writes (`github_commit_file`, `github_open_pr`, `github_fork`) always wait for a one-time approval: `guardSkillCall` in `brain.ts` normalizes the branch to `dione/<task-slug>` (`dioneBranchName` in `lib/git-guard.ts`, mirrored by `_branch_name` in the skill), builds a `ChatGitWriteDetails` preview (diff from `lib/diff.ts`), and `requestPermission` sends it with the permission event, which `ActionCard.tsx` renders with Approve/Cancel. The skill writes to a fork when the account has no push access. `gitSafetyViolation` in `lib/git-guard.ts` runs on sandbox shell commands, `run_pc_command`, and `/api/pc/exec`: Dione may never push to `main`/`master`/`production` (or push without naming the destination), and no actor may force-push over or delete those branches, mirror-push, delete a repository, or print tokens or credential files. Question-skill cards with a `form` render as `ChoiceFormCard`.
10. After the tool loop, `lib/ai/agents/critic.ts` reviews the reply. Deterministic checks always run: links must match URLs that tools or the conversation returned, and leaked tool or gallery markup and unclosed code fences are cleaned up, broken LaTeX (unpaired `$$`, `\(`/`\)`, `\[`/`\]`, `\begin`/`\end`, or math braces) triggers a fix, and on web turns a reply that calls an old year current ("as of 2023") while the sources have newer data is sent back. If an image search ran but no images were shown, a reply that claims to show images is rewritten, and any claim left after that is replaced with a plain "couldn't show images" notice. Research and chart turns also get one model review, given today's date, for grounding, category mixing, chart validity, and recency. In coding mode, workspace files edited without a later passing check get a sandboxed `tsc --noEmit`, `py_compile`, or pytest run. Findings trigger at most one correction pass: a rewrite for text issues, or up to six more tool rounds for a failing code check.

11. Context is sized from the model's real window. `lib/ai/model-context.ts` reads it from the provider's OpenAI-compatible `/models` entry (`context_window`, `context_length`, and similar fields; cached per endpoint and model, 32k assumed when the provider publishes nothing). Stored history gets a quarter of the window (40% in RP) through `buildManagedHistory`, which summarizes older turns. Inside a turn each tool result is capped at a slice of the window, and before every model call `compactToolLoop` shrinks tool results older than the last two rounds to short digests (and the recent ones too if the prompt is still too large); full outputs stay in workspace logs and are still used for link verification. The reply's `context_usage` event reports the provider's `prompt_tokens` against the window, which the composer's context pill shows.
12. After `done`, the route keeps the stream open for up to 8 s for `lib/ai/turn-extras.ts`: one router-model call returns three follow-up prompts grounded in the reply (`follow_ups`, saved in the message meta and shown as "Try next" chips; none for small talk, where the first turn shows starter prompts instead) and, on the conversation's first meaningful task, a short title (`title`). `chat_sessions.title_source = 'ai'` keeps that title from being replaced by the browser's first-message title. `components/chat/ai.ts` resolves the reply at `done` and keeps reading for these events.

When debugging a turn, inspect the boundary in order: browser request and selected conversation → route validation/auth → loaded settings/history → capability plan/tool call → provider response/tool result → emitted stream events → client parser and UI. Provider retry behavior is in `lib/ai/provider-retry.ts`; public chat error translation is in `app/api/chat/route.ts`.

### Modes

`ChatMode` is declared in `interface/chat.ts`; labels and descriptions are in `components/chat/types.ts`. Prompt files live in `lib/ai/workplace/modes/` (`rp.md`, `coding.md`, `agentic.md`, `live.md`, `chess.md`). Mode affects instructions, conversation context, memory retrieval, and sometimes UI flow. It is not an access-control boundary: the skill registry exposes discovered skills across modes. Cross-mode conversation lookup is an explicit per-message feature and is separate from skill access.

## 3. Data, settings, and files

### SQLite access layers

The default runtime database is `data/app.db`. Several modules open it directly, so preserve the shared path and user scoping:

| Data | Implementation | Details |
| --- | --- | --- |
| Users and base chat settings | `prisma/schema.prisma`, `prisma/migrations/`, `lib/db.ts` | Prisma `User` and `Settings` models. The schema points at `data/app.db`. |
| Extended per-user settings | `lib/setting/settings.ts` | `VoiceSettings` is created and read with raw SQL through Prisma; non-base fields such as decision, search, voice, RP, PC path, and persona settings are JSON in that table. |
| Chats and conversation state | `lib/ai/memory.ts` | `better-sqlite3` tables for sessions, messages, artifacts, task state, chess, RP characters, player history, long-term memory, and FTS indexes. |
| Vision searches and feedback | `lib/ai/vision/store.ts` | `better-sqlite3` tables for search sessions, saved images, feedback, query cache, and the per-conversation seen-image set (`vision_seen_images`) that keeps later searches from repeating images. Defaults to `data/app.db`; `HINA_VISION_DB_PATH` can override this database path. |

The auth and chat tables are not all represented in Prisma migrations. `memory.ts` and the vision store create and evolve their tables at runtime. For schema changes, first find which implementation owns the table; do not add a Prisma migration for a table maintained by another layer without planning the transition. Never reset a real user's database as a debugging shortcut.

Conversation, setting, file, RP-character, vision, and player queries must be scoped to the authenticated `userId`. Chat memory has mode and optional RP-character dimensions. Preserve these in reads, writes, and deletes. Legacy shared memories exist and should not silently cross into isolated modes.

### Settings

`interface/settings.ts` defines the settings shape. `components/chat/types.ts` has browser defaults and normalization. `components/chat/SettingsModal.tsx` edits settings. `app/api/settings/route.ts` authenticates and calls `lib/setting/settings.ts`, which sanitizes values and splits persisted settings between Prisma's `Settings` model and the raw-SQL `VoiceSettings` table.

When adding a setting, update all relevant layers: interface type, browser default/normalization, settings UI, server sanitization, persistence read/write, and the feature that consumes it. Do not send provider keys to unauthenticated routes or log them.

### User files and generated output

- `lib/files/user-input.ts` writes uploads under `data/input/<userId>/`; `/api/files` validates ownership for upload, read, and delete. Current limits are 10 files, 50 MB each, and 150 MB per batch.
- `lib/files/user-output.ts` maps skill output below `data/output/<userId>/<skillId>/`; `/api/skill-output` serves a checked relative path to the owner.
- The workspace panel (`components/chat/WorkspacePanel.tsx`, widened with its expand button) is a shared mini-IDE over `project/`; its parts live in `components/chat/ide/` and the shared path, manifest, review, and shell helpers in `lib/workspace/server.ts`:
  - Files: explorer with Ctrl/⌘P fuzzy open, new file/folder, and M/A/U dots (real `git status` run inside the sandbox for git projects, otherwise the workspace manifest), plus a CodeMirror 6 editor with tabs and Ctrl/⌘S. Saves check the file's sha256, so an edit Dione made meanwhile shows a conflict banner instead of being overwritten.
  - Review: `meta/review/<path>` holds what the user last accepted (default: the uploaded original, or empty for files Dione added). The editor shows the difference as inline hunks (`@codemirror/merge`); Accept moves the baseline, Reject rewrites the file. `meta/` is mounted read-only in the sandbox.
  - Terminal: `/api/workspace/terminal` runs each command through manage-files `run_shell` (same sandbox, limits, and redaction as Dione's commands) with `HINA_SHELL_CWD`, `HINA_SHELL_LOG_NAME`, and `HINA_SHELL_ACTOR` set, and streams the redacted log as NDJSON. `cd` is resolved without a process and cannot leave `project/`. `gitSafetyViolation(command, "user")` hard-blocks; `destructiveCommandReason` (`rm -rf`, `find -delete`, `git clean -f`, `git reset --hard`, `git push --force`, sudo and system-path writes) and network commands under the "ask" policy return 409 until the user approves. Dione's own destructive `run_shell` commands also wait for approval unless permission mode is "allow". Aborting the request stops the command. Both actors' commands share `logs/`; failures offer "Ask Dione to fix", which posts to chat through the `dione:send-message` event. Dione's running commands stream into the same view (the log list shows the end of a running command's output, redacted).
  - Run: the editor's Run button (F5, Ctrl/⌘+Enter) saves the file and asks the Terminal to start it with a command picked by `lib/workspace/run-plan.ts` from the extension and imports (HTML opens in Preview). Servers, games, and watchers run in the background (`background: true`, also automatic for recognized dev-server commands): `run_shell` starts them detached with their output going to their `logs/` file, returns after a few seconds, and records them in `meta/processes/`; the terminal keeps following the log, and the bar above it (`/api/workspace/processes`, which calls `list_processes`/`stop_process`) lists what is running with Stop buttons. Desktop programs (tkinter, pygame, Qt, plotting windows) run with `gui: true`: always in the local Bubblewrap sandbox with the host X11/Wayland, GPU, and audio sockets mounted, so the window opens on the user's own desktop. GUI runs are refused unless the user is the admin with host access turned on (`isHostPcOwner` in `lib/pc-bridge.ts`), and Dione's GUI runs also wait for approval unless permission mode is "allow".
  - Preview inlines a project HTML file's local CSS, JS, and images into the CSP-locked `HtmlArtifactPreview` frame, or frames a localhost dev-server URL with `sandbox="allow-scripts allow-forms"`. Problems runs tsc (per tsconfig root with local dependencies) and a Python syntax pass in the sandbox; clicking a diagnostic opens the editor at that line.
- Generated GUIs (`HtmlArtifactPreview.tsx`) run in `sandbox="allow-scripts"` iframes with a strict CSP. Their only channel out is `window.dione.send(action, payload)` from `lib/ai/gui-bridge.ts`: the parent checks the source window and bridge id, validates the action (`ask_dione`, `copy_text`, `open_link` https-only, `download_file` text types) and payload size, rate-limits to 5 requests per 10 seconds, and runs nothing until the user clicks Allow. `ask_dione` reaches `ChatWorkspace` as a `dione:send-message` window event.
- Workspace shells: Docker mode caps memory (4g), CPUs, and pids; Bubblewrap mode binds only system paths and the workspace (no home, `.env`, `.ssh`, or `~/.hina_github.json`), runs inside a transient `systemd-run --user` scope with `MemoryMax=4G` and `TasksMax=512` when the user manager is reachable and supports `--expand-environment=no` (`HINA_SANDBOX_CGROUP=0` disables it), and sets 1 GiB file-size and zero core-dump rlimits. Both modes keep the output caps and secret redaction; foreground commands keep the per-command timeout, while background runs have none and are stopped from the processes bar or `stop_process`. A GUI run can draw on and read input from the user's display, so it is a deliberate exception to the sandbox's isolation from the desktop.
- `skills/manage-files` maintains per-user, per-conversation workspaces in skill output. `/api/workspace` exposes workspace trees, logs, and unified diffs to that user, manages its optional Docker workspace container, and (`action: "github_commit"`) commits selected project files to a `dione/<task>` branch through the GitHub skill after the user reviews them in `WorkspaceCommit.tsx`, which also lists Dione's pull requests for the repository (`action: "github_prs"`). The agent identity, its token, and the optional Co-authored-by trailer come from `~/.hina_github.json` (`lib/github-identity.ts`); the skill prefers that token over GitHub App or `GITHUB_BOT_TOKEN` credentials so commits come from a real account, and the token never reaches the browser.
- Speech cache data is under a relative folder inside `data/`, partitioned by user. The video player's temporary byte cache uses the absolute directory configured in Settings and is outside `data/`; persistent downloads use a separate `downloads/` subfolder that survives cache cleanup and has its own remove controls.

`data/` contains private runtime state and is gitignored. Do not copy real user files, databases, logs, API keys, or environment values into source, examples, or issue reports.

## 4. Feature map and debugging paths

| Feature / symptom | Start here | Follow through |
| --- | --- | --- |
| Login, redirect, session expiry | `components/auth/LoginForm.tsx`, `app/api/auth/*` | `lib/auth/password.ts`, `jwt.ts`, `session.ts`, `proxy.ts`, Prisma `User` |
| Chat history missing or wrong mode | `ChatWorkspace.tsx`, `components/chat/ai.ts` | `app/api/chat/route.ts` GET/POST, then `lib/ai/memory.ts` user/mode/RP-scoped queries |
| Model error, no answer, retry delay | `components/chat/ai.ts` | chat route error mapping, `lib/ai/brain.ts`, `lib/ai/provider-retry.ts`, account settings |
| PDF export or skill artifact | `skills/pdf/skill.py`, `skills/gui.py` | `lib/ai/skills/index.ts`, `lib/ai/brain.ts`, `components/chat/SkillArtifacts.tsx` |
| A tool was not selected or called | `lib/ai/decision.ts`, `lib/ai/brain.ts` | current mode prompt, skill registry, tool schema, tool execution result |
| Skill missing, Python error, no artifact | `/skills`, `components/chat/SkillPlayground.tsx` | `lib/ai/skills/index.ts`, `skills/<id>/skill.md`, optional `skill.py`, `skills/bridge.py`, then artifact renderer |
| Search or image result issue | `app/api/search/route.ts`, `app/api/vision/search/route.ts` | `lib/ai/search.ts`, `lib/ai/vision/query*.ts`, provider adapters, ranking/validation, `vision/store.ts`, gallery UI |
| Uploaded file unavailable | `ChatInput.tsx`, upload state in `ChatWorkspace.tsx` | `/api/files`, `lib/files/user-input.ts`, manage-files tool and session workspace |
| Download or generated file unavailable | `SkillArtifacts.tsx` | `/api/skill-output`, `lib/files/user-output.ts`, skill output directory and safe relative path checks |
| PC browse/stream/command issue | `PcExplorerModal.tsx` | `/api/pc`, `/api/pc/stream`, `/api/pc/exec`, `lib/pc-bridge.ts`, user settings, permission event and response route |
| Approval card never continues | `PermissionCard.tsx`, `ActionCard.tsx` | `lib/ai/permissions.ts`, `/api/permissions/respond`, active chat request/stream in `ChatWorkspace.tsx` |
| Chess state or illegal move | `ChessRoom.tsx`, `ChessBoard.tsx` | `/api/chat` chess action branch, `components/chess/chess.ts`, `lib/ai/chess-engine.ts`, Stockfish path |
| Speech/transcription failure | `components/chat/speech.ts`, `VoiceCall.tsx` | `/api/audio/speech`, `/api/audio/transcriptions`, settings, provider endpoint/key |
| Video resolution/cache/playback | `LocalPlayer.tsx` | `skills/player/skill.py`, `skills/player/server.py`, `/api/player/*`, `playerStoragePath`, `yt-dlp` and JS runtime |
| RP character or continuity issue | `app/rp/page.tsx`, RP selector in `ChatWorkspace.tsx` | `/api/rp/*`, `memory.ts` character-scoped records, RP mode prompt |
| Floating Dione helper wrong or silent | `components/brand/DioneBuddy.tsx` (ask panel on Settings and other helper pages; chat uses `companion` mode), the page's `HelpContext`, and in chat `buddyMood`, `buddyAway`, `reviewReply`, and `BuddyNowPanel.tsx` | `/api/assistant`, `lib/help/guide.ts` (prompt guide and offline answers), `interface/assistant.ts`, user's completion settings |
| Type or framework/build error | Relevant component/route | `interface/` contracts, installed Next guide, `next.config.ts`, then package scripts |

Useful file groups:

| Area | Main locations |
| --- | --- |
| App routes and handlers | `app/` |
| Browser chat and settings | `components/chat/` |
| Shared browser/server contracts | `interface/` |
| Chat orchestration, search, decision, retries | `lib/ai/brain.ts`, `lib/ai/search.ts`, `lib/ai/decision.ts`, `lib/ai/provider-retry.ts` |
| Subagents and per-message chat state | `lib/ai/agents/`, `lib/ai/message-meta.ts`, `lib/ai/chat-history.ts` |
| Vision pipeline | `lib/ai/vision/` |
| Authentication and persistence | `lib/auth/`, `lib/db.ts`, `lib/setting/settings.ts`, `lib/ai/memory.ts` |
| Skills and bridge protocol | `skills/`, `lib/ai/skills/index.ts` |
| Runtime and container | `Dione.sh`, `Dockerfile`, `docker-entrypoint.sh`, `.dockerignore` |

## 5. HTTP API map

All handlers are under `app/api/`. Protected routes should authenticate with `getSessionUser()` before touching user data. Keep ownership in storage queries, not just in UI checks.

| Route | Responsibility |
| --- | --- |
| `/api/auth/register`, `/login`, `/logout`, `/me` | Create account, issue/clear auth cookie, report current user |
| `/api/chat` | List conversations, stream chat/tool turns, and process chess actions |
| `/api/settings` | Read and save current account settings |
| `/api/search` | Web and image search endpoint used by the browser |
| `/api/vision/search`, `/history`, `/feedback` | Vision search, history, saved images, and feedback |
| `/api/audio/speech`, `/transcriptions` | TTS and audio transcription provider requests |
| `/api/files`, `/api/skill-output`, `/api/image-proxy` | Private user files, skill output, and validated image proxy |
| `/api/skills/preview`, `/interaction`, `/image-create` | Skill Lab execution, interactive skill answers, image generation |
| `/api/pc`, `/pc/stream`, `/pc/exec`, `/permissions/respond` | Allowed host-folder browsing, range media, command execution, approval response |
| `/api/rp/characters`, `/rp/settings` | RP character library and RP model settings |
| `/api/assistant` | Floating helper answers: streams plain text from the user's own completion model (with up to 8 recent chat turns when asked from a chat), or 409 `offline` so the browser falls back to `lib/help/guide.ts` |
| `/api/player/progress`, `/player/reopen` | Persist playback progress and reopen a saved player source |
| `/api/workspace` | Per-user manage-files workspace metadata, logs, and container lifecycle |
| `/api/workspace/files`, `/terminal`, `/problems` | IDE file tree, read/save/review, streamed shared terminal, and tsc/Python diagnostics |

## 6. Skills and streamed artifacts

`lib/ai/skills/index.ts` scans `skills/<skill-id>/skill.md` and optional `skill.py`. Skill metadata and function contracts are documented in [skills/README.md](skills/README.md). The bridge executes Python modules as local server-side code with time/output limits; these limits do not make arbitrary skill code safe. Review skills as executable code and add only dependencies the project needs.

Progress and GUI artifacts travel through the skill bridge's event protocol, separately from the function's JSON-compatible result. To add or change an artifact, update:

1. `interface/chat.ts` artifact/event types.
2. Python helper in `skills/gui.py` if skills need to emit it.
3. Validation/normalization in `lib/ai/skills/index.ts`.
4. Stream parsing/state in `components/chat/ai.ts` and `ChatWorkspace.tsx`.
5. Rendering in the appropriate component under `components/chat/`.
6. Persistence/reload behavior if the artifact should survive page reloads.

Use Skill Lab at `/skills` to validate a documented executable function and inspect emitted artifacts without spending a model call. Do not print debug lines to Python stdout; stdout is part of the bridge protocol.

## 7. Change recipes

### Add or change a chat setting

Update `interface/settings.ts`, `components/chat/types.ts` defaults and normalizer, `SettingsModal.tsx`, `lib/setting/settings.ts` sanitizer and persistence, then the consuming server/client feature. Check whether the value belongs in the Prisma `Settings` model or the JSON-backed `VoiceSettings` record; they are not the same persistence path.

### Add a mode or mode behavior

Update `ChatMode` and `ModeOption` contracts, `CHAT_MODES`, mode selector/workspace flows, `lib/ai/workplace/modes/<mode>.md`, memory/context behavior, and any chess-specific or RP-specific route handling. Keep mode validation in server code aligned with the shared type. Do not assume a prompt mode is an authorization boundary.

### Add or change a tool

Trace capability selection in `lib/ai/decision.ts` and tool declarations/execution in `lib/ai/brain.ts`. A confident router verdict (`routerIsConfident`) overrides keyword heuristics: `delegate_subagents` is offered only when `needsSubagents` is set or the router is unsure, and image-search calls are refused on turns whose attached screenshots the user is asking about. OCR context labels images as `[Image #N attached on THIS message]` or `[Earlier image #N, from a previous message]`. Preserve a stable argument/result schema, ownership checks, streamed activity events, cancellation, and errors. Add the UI side when the tool emits a new artifact.

### Add a Python skill

Follow `skills/README.md`: create `skills/<id>/skill.md`, add an optional `skill.py`, document each callable function to match its Python signature, and emit artifacts through `skills/gui.py`. Check if required packages belong in `requirements.txt`. Test it through Skill Lab when verification is requested.

### Change persistence

Find the table owner first: Prisma schema/migrations, `VoiceSettings` raw SQL, `lib/ai/memory.ts`, or `lib/ai/vision/store.ts`. Preserve existing data, user scoping, migration compatibility, and any FTS triggers/indexes. Runtime-created tables still need a safe upgrade path for old databases. Next dev keeps these connections in `globalThis` across module reloads, so schema setup that only runs when a connection opens never reaches an already-running server. `lib/ai/memory.ts` re-checks its newer tables per query; `lib/ai/vision/store.ts` re-runs `ensureVisionSchema` when `VISION_SCHEMA_VERSION` changes, so bump that constant with every vision schema change.

### Change a streamed event

Update `interface/chat.ts`, server event producer, `components/chat/ai.ts` parser, workspace message state, and renderer. Consider cancellation, reconnect/reload behavior, and what the event should persist in SQLite.

## 8. Setup, operations, and local state

The package scripts are `npm run dev`, `npm run build`, `npm run start`, and `npm run lint`. Use these directly when you only need the local app. `npm run start` expects an existing production build.

`Dione.sh` provides `prod` (the default), `dev`, `build`, `setup`, `status`, `logs`, and systemd service commands. Before `dev`, `prod`, `build`, and the service's `serve`, it runs an idempotent setup: it checks Node.js 22+, npm 10+ and Python 3.8+; creates `data/` (and notes that a leftover `.env` is unused once `data/config.json` exists); runs `npm ci` when a fingerprint of `package.json`, `package-lock.json` and the Node ABI changes; creates `.venv` and installs `requirements.txt` (non-fatal); runs `prisma generate` when the schema or client version changes; and runs `prisma migrate deploy`, seeding a new database if `package.json` configures `prisma.seed`. Fingerprints live in `node_modules/.dione-*.sha` and `.venv/.dione-requirements.sha`. `DIONE_SKIP_SETUP=1` and `DIONE_SKIP_PYTHON=1` skip parts of the setup.

Never run `prisma db push` against `data/app.db`: the file also holds runtime-created tables (`lib/ai/memory.ts`, `lib/ai/vision/store.ts`, raw-SQL `VoiceSettings`), and `db push` would drop them. When `data/app.db` has no `_prisma_migrations` table, `Dione.sh` compares it with `prisma/schema.prisma`; if Prisma would only drop non-Prisma tables, it backs the file up to `data/app.db.pre-baseline-*.bak` and marks the existing migrations as applied, otherwise it stops and prints the differences. The schema and the runtime stores use `data/app.db` directly.

The app runs locally without `cloudflared`; add `--tunnel` to `dev`, `prod`, or a service installation to enable the optional public Quick Tunnel. Both development and production choose a free port beginning with `HINA_PORT`, then `PORT`, then `3000`, unless `--port` is supplied. `prod` builds automatically when `.next/BUILD_ID` is missing or a source file is newer than it (`build_outdated_by`); `--no-build` runs an outdated build as is. Runtime logs, setup logs (`setup.log`, `pip-install.log`) and optional tunnel state are written to `.dione-run/`.

Install a user service with `./Dione.sh service install` or a system service with `sudo ./Dione.sh service install --scope system --user <account>`. A user-service install sets up and builds Dione first when no production build exists. For a system service, run `./Dione.sh build` as the account that will run Dione before installing. Service actions accept `--scope user|system`: `start`, `stop`, `restart`, `status`, `logs`, and `uninstall`. User services run under the current login manager; enable systemd lingering if they need to run without a login session. System services bind to localhost and run under the selected account.

For direct local development without the launcher (`./Dione.sh setup` performs the equivalent steps):

```bash
npm ci
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
mkdir -p data
npx prisma generate --schema prisma/schema.prisma
npx prisma migrate deploy --schema prisma/schema.prisma
npm run dev
```

The production Docker entrypoint deploys Prisma migrations before starting Next when the database or migration marker requires it. The image runs as the `node` user; persist `/app/data`, which also holds `config.json` and its generated sign-in secret. The image does not include a host home-directory mount. The manage-files feature may separately use Docker and `/api/workspace` for its per-conversation workspace container.

Dione reads no configuration from environment variables. Install-wide settings live in `data/config.json` (`lib/app-config.ts`, mode 0600), which is created on first use with a random sign-in secret and, once, from any legacy `.env` values still in the process environment (`AUTH_SECRET`/`JWT_SECRET`, `HINA_PC_OWNER_USER_ID`, `STOCKFISH_PATH`, image-search keys). The admin is the lowest existing user ID unless the file names another existing account (`lib/app-admin.ts`); only the admin can read or change these values through **Settings → This Computer & Admin** (`/api/settings/app`), secret values are never returned to the browser, and the host PC bridge, read-only host paths, and GUI runs need the admin's `hostPcAccess` switch. `lib/app-config.ts` must not import Prisma because `proxy.ts` reaches it through `lib/auth/jwt.ts`. GitHub token and App credentials live in the machine-wide `~/.hina_github.json` that `skills/github` reads. Launcher-only switches remain for `Dione.sh`: `HINA_PORT`, `DIONE_SKIP_SETUP=1`, and `DIONE_SKIP_PYTHON=1`; tests may set `HINA_VISION_DB_PATH` and call `setAppConfigFileForTests`.

ESLint stays on the version line `eslint-config-next` supports; `package.json` `overrides` align the ESLint peer of `eslint-plugin-import`, `eslint-plugin-jsx-a11y` and `eslint-plugin-react`, whose published ranges stop at ESLint 9. Remove an override once that plugin declares ESLint 10 support.

Provider API keys are configured per account in Settings. `.env`, `data/`, `.dione-run/`, `node_modules/`, `.next/`, `.venv/`, and logs are local/runtime state and must stay out of commits.

## 9. Debugging and verification workflow

1. Reproduce the reported behavior and identify the exact route, component, or skill involved.
2. Follow the request across its adjacent boundaries using the maps above. Check the actual payload/event and server response before changing code.
3. Check the relevant account settings, persisted row or runtime file, user ID, mode, and RP character scope.
4. Make the smallest complete fix at the responsible layer and update its contract and dependent renderer/persistence path.
5. Inspect the diff for unrelated edits, secrets, generated state, and changes to shared data behavior.
6. Use a focused validation that matches the change when verification is requested. Do not add or run tests unless the user asks.

Useful checks, when requested:

```bash
npm run lint
npx tsc --noEmit
npm run build
```

There is a focused vision test at `tests/vision/vision.test.ts`, but no test script is declared in `package.json`. Avoid invoking a test framework or adding tests unless requested.

## 10. Framework and repository instructions

This project pins Next.js 16.5.1. Before a Next.js-specific code change, read the relevant guide in `node_modules/next/dist/docs/` and follow its installed version's conventions. Preserve the Next-generated instruction and feedback blocks in `AGENTS.md`; `next dev` may restore them. Check `AGENTS.md` before implementation work.

The project is licensed under MIT. See [LICENSE](LICENSE).
