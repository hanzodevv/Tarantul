# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

tarantul is a lightweight personal AI assistant framework written in TypeScript on the [Bun](https://bun.sh) runtime. It supports 23+ LLM providers, a tool-execution agent loop, multi-channel chat (Telegram/Slack/Discord), cron scheduling, a skill system, MCP client tools, and an OpenAI-compatible HTTP API. Its defining feature is a real long-term memory: per-session MEMORY.md + dated daily logs + atomic, `[[wikilink]]`-connected notes (`notes/<Name>.md`), indexed in SQLite for hybrid keyword (FTS5/BM25) + semantic (embedding) search with wikilink graph expansion and auto-consolidated into a knowledge graph the agent builds and traverses itself (`src/agent/memory*.ts`). It is Bun-native and zero-framework by design.

## Commands

```bash
bun install                 # install deps
bun test                    # run all tests (coverage on by default via bunfig.toml)
bun test tests/api.test.ts  # run a single test file
bun test -t "name"          # run tests matching a name
bun run typecheck           # tsc --noEmit (strict)
bun run lint                # biome check src tests
bun run format              # biome format --write src tests
bun run tui:fixture         # scripted TUI with no provider/network (FIXTURE_MODE=start|chat|onboard|perf)

bun run start onboard       # create ~/.tarantul/config.json + workspace (TUI wizard when TTY)
bun run start agent         # interactive fullscreen TUI; plain line REPL when not a TTY
bun run start agent -m "…"  # one-shot; also accepts piped stdin
bun run start serve         # OpenAI-compatible API server (default 127.0.0.1:8900) + channels
bun run start version       # print version
```

There is no build step for normal use — Bun executes the TypeScript directly. `tsconfig.json` sets `outDir: ./dist` only for `tsc` output; runtime entry is `src/cli/main.ts`. CI runs typecheck, test, and lint (lint is advisory).

## Conventions

- **Relative imports use a `.js` extension** even though the files are `.ts` (required by `moduleResolution: bundler` + `verbatimModuleSyntax`). Match this — `import { X } from "./foo.js"`, not `"./foo"`.
- The `@/*` path alias maps to `src/*` (tsconfig `paths`).
- **Strict TypeScript with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`.** Indexed access yields `T | undefined`; optional props cannot be assigned `undefined` explicitly. The linter (`biome`) treats unused vars/imports as errors and non-null assertions / `any` as warnings.
- **Bun-native, zero-framework.** Use `Bun.spawn`, `Bun.file`, `Bun.write`, `Bun.serve()`, `Bun.which()` directly. The HTTP API is a raw `Bun.serve()` fetch handler — no Express/Hono. `bun:sqlite` backs the memory index.
- **TUI code uses `@opentui/react`** (`/** @jsxImportSource @opentui/react */` must be the first line of every `.tsx` file); `src/cli/tui/` is the only fullscreen UI. Do not reintroduce Ink.

## Architecture

The agent is a single tool-using loop (`src/agent/runner.ts`, `AgentRunner`) shared by every front end. The CLI (`cmdAgent` in `src/cli/main.ts`), the API server (`src/api/server.ts`), and chat channels (through `AgentLoop`, `src/agent/loop.ts`) all build messages, hand them to a configured `LLMProvider`, and run the same iterate-tools-until-final-answer cycle.

Request flow: front end → `buildMessages()` (`src/agent/context.ts`) assembles system prompt + history + user turn → `AgentRunner.run()` calls the provider, executes any returned tool calls via the `ToolRegistry`, appends results, and loops until the model returns a final answer or `maxToolIterations` is hit. `AgentRunner` reports progress/tool events through `AgentHook` (`src/agent/hook.ts`); the TUI wraps it as `TuiHook` and the API/server has `api/hook.ts`.

Key subsystems:

- **`providers/`** — `LLMProvider` abstraction with two backends: `anthropic.ts` (native SDK: streaming, thinking blocks, prompt caching) and `openai_compat.ts` (everything else). `registry.ts` holds 23 `ProviderSpec` entries; `factory.ts` selects the backend per the configured model/provider. `pricing.ts` holds best-effort per-model USD prices for usage cost estimates.
- **`agent/`** — `runner.ts` (the loop), `loop.ts` (`AgentLoop`: bus-driven turns, cron jobs, global turn mutex, memory consolidation), `message-buffer.ts`, `context.ts`, `hook.ts`, `usage.ts` (per-session token/cost totals in session metadata), `tools/`, and the memory stack `memory.ts` (`MemoryStore`, `MemoryStoreRegistry`, `MemoryConsolidator`), `memory-index.ts`, `memory-embeddings.ts`, `memory-chunk.ts`, `memory-setup.ts`.
- **`agent/tools/`** — `Tool` base + `ToolRegistry`. Built-ins: `shell.ts` (`exec`), `filesystem.ts` (`read_file`, `write_file`, `edit_file`, `list_dir`), `cron.ts` (`cron`), `memory.ts` (`memory_search`, `memory_get`, `memory_links`, `memory_write` backed by `MemorySearchService`), `web.ts` (`web_search`, `web_fetch`, with `html.ts` readability extraction and `ssrf.ts` private-address guard), `search-providers.ts` (DuckDuckGo/SearXNG/Brave/Tavily), and `mcp.ts` (wraps tools from `tools.mcpServers` MCP servers via `@modelcontextprotocol/sdk`). Tools validate params against JSON Schema with type casting. Guards can block an action and offer it to the user via the `AskPermission` callback (`PermissionRequest` in `base.ts`); when no callback is wired, guards hard-deny. `ReadFileTool` takes `extraAllowedDirs` to expose the skills dir.
- **Memory** — one store + index per session key under the workspace; `MemoryIndex` uses `bun:sqlite` with FTS5, packed Float32 embeddings (JS cosine — sqlite-vec is unavailable), link table for `[[wikilinks]]`, temporal decay for dated logs, 1-hop graph expansion, and MMR re-ranking. Requires `tools.memory` config; embeddings are optional and degrade to keyword-only.
- **`config/`** — Zod schemas (`schema.ts`) + JSON loader/saver (`loader.ts`, default `~/.tarantul/config.json`, missing file yields defaults, malformed file throws); runtime paths under `~/.tarantul/` resolved in `paths.ts`; `settings.ts` (`SettingsController`) validates, mutates the live config leaf in place, persists, and fires hooks for the `/settings` and `/model` flows.
- **`session/`** — JSONL conversation persistence with in-memory cache; `SessionManager`/`Session`; `getHistory()` projects only LLM-safe fields; `metadata` holds usage totals.
- **`bus/`** — `AsyncQueue<T>` + `MessageBus` for async channel I/O; `events.ts` derives session keys and message shapes.
- **`channels/`** — `BaseChannel` (ACL via `allowFrom`, streaming) with Telegram (grammY), Slack (Bolt Socket Mode), Discord (discord.js) adapters; `manager.ts` runs the outbound dispatch loop with delta coalescing + retry; `registry.ts` builds configured channels.
- **`cron/`** — single-timer `CronService` using `croner`; supports one-shot (`at`), interval (`every`), and cron expressions with timezone validation.
- **`skills/`** — `SkillsLoader` discovers `SKILL.md` files (YAML frontmatter) from `~/.tarantul/workspace/skills/` (priority) and the builtin `skills/` dir at repo root. Some skills are always-loaded; others load on context match.
- **`command/`** — slash-command router (`router.ts`, `builtin.ts`) for channel/CLI commands (`/new`, `/stop`, `/restart`, `/status`, `/usage`, `/help`).
- **`api/`** — OpenAI-compatible server: `POST /v1/chat/completions` (JSON + SSE), `GET /v1/models`, session CRUD (`/v1/sessions`, `/v1/sessions/:id`, `/v1/sessions/:id/clear`), `POST /v1/cancel`, `GET/PATCH /v1/settings`, `GET /v1/settings/providers`, `POST /v1/settings/model`, `GET /v1/status`, `GET /v1/usage[/:session_id]`, permission endpoints (`/v1/permissions/pending`, `/v1/permissions/:id/resolve`), `GET /v1/help`, `GET /health`; Bearer auth (`api.apiKey`), per-session mutex, session multiplexing via a `session_id` field. `permissions.ts` (`PermissionRegistry`) holds pending prompts for remote approval. See `docs/SERVE_MODE.md`.
- **`cli/`** — `main.ts` (arg parser, `onboard`/`agent`/`serve`/`version`, wires config, provider, tools, MCP, memory, sessions). Fullscreen UI: `tui/` (OpenTUI + React: `App.tsx`, `store.ts` reducer slices, `screen.ts`, `actions.ts`, components, `views/settings.tsx`, `views/onboard.tsx`, `settings/registry.ts` settings field definitions, `fixture.tsx`). Non-TUI output and helpers: `render.ts` (`printResponse`/`printProgress` for `-m` and pipes, `displayWidth`, tool labels), `repl.ts` (CLI history, piped stdin), `chat-sessions.ts` (multi-session CLI ids + active pointer + leave-flow titles; all CLI chats share memory key `cli:direct`). `docs/CLI_TUI.md` documents the TUI architecture, keys, settings and gotchas.

## Performance-sensitive code

The agent core is deliberately RAM-optimized; preserve these patterns when editing `src/agent/`:

- `MessageBuffer` windows context with a `windowStart` pointer — **never clone the message list**. `toProviderView()` / `toProviderViewWith()` are the only per-call shallow copies.
- `applyToolResultBudget()` / `enforceContextBudget()` mutate or shift in place.
- `TokenTracker` (`utils/tokens.ts`) keeps O(1) incremental token counts via a parallel array + `WeakMap` per-message cache.
- `LazyImageBlock` defers base64 encoding until send; `SystemPromptCache` is keyed per session (LRU-cap 64) and rebuilds only when bootstrap-file mtimes, memory, skills, always-skills, or tool names change.

When touching these, prefer conditional-copy (return the same reference when nothing changed) over allocating new arrays/objects.

## Tests

`bun test` runs all suites in `tests/` (one file per area: `agent-core`, `api`, `channels`, `chat-sessions`, `cli`, `config`, `cron-memory`, `memory-search`, `providers`, `session-bus`, `settings`, `settings-registry`, `skills`, `ssrf`, `state`, `text`, `tools`, `tui`, `utils`, `web`). Coverage is enabled by default and the per-test timeout is 30s (`bunfig.toml`). `bench/` holds TUI benchmarks (`tui.bench.ts`, `tui-render.bench.ts`).

## Git Workflow

- **Always work on a new, appropriate branch.** Never work directly on `main` or another shared branch. Use conventional prefixes: `feat/`, `fix/`, `chore/`, `refactor/`, `docs/`, `test/`, etc.
- **Commit after every change.** Each logical change must be committed before moving on to the next one.
- **Keep commit messages short and clear.** Describe what changed in a concise way. No long explanations, essays, or two-kilometer monologues.

## Agent skills

### Issue tracker

Issues live as GitHub Issues (managed via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical five: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout — one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`. (Neither exists yet; proceed silently if absent.)
