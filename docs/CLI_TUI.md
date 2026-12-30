# Tarantul CLI — Fullscreen TUI (OpenTUI)

`tarantul agent` in a terminal opens a fullscreen app on the alternate screen
buffer: start screen, chat, sessions, model picker, command palette, settings
and onboarding all live in one window. The agent core, providers, memory and
tools are untouched — the UI only talks to them through the contract below.

This document explains the architecture so future changes don't regress the
layout, performance or the agent ↔ UI boundary.

## Modes

| Invocation | What runs |
| --- | --- |
| `tarantul agent` (TTY) | Fullscreen TUI (`src/cli/tui/run.tsx#mountTui`) |
| `tarantul agent` first run (no config) | Same mount opens on the `onboard` view |
| `tarantul agent -m "…"` | One-shot: `runTurn` + `printResponse` (no TUI) |
| `echo … \| tarantul agent` | Piped stdin: one turn + `printResponse` (no TUI) |
| `tarantul agent` with stdout redirected | Plain line-based REPL fallback |
| `tarantul onboard` (TTY) | Standalone onboarding screen (`runOnboardingTui`) |

## Layout

```
┌ header:  ◆ tarantul <view>            workspace | ⠿ Ns · ctrl+c to cancel ┐
├───────────────────────────────────────────────────────────────────────────┤
│ body:  transcript (or start screen)                                        │
│        ── settings view / onboarding view replace the transcript ──        │
├───────────────────────────────────────────────────────────────────────────┤
│       [↓ new messages]   [inline permission card]                          │
│       overlay: modal (bottom-anchored) | command palette | autocomplete    │
├───────────────────────────────────────────────────────────────────────────┤
│ composer (chat only):  ╭────────────────────────────────────────────────╮  │
│                        │ ❯ draft                                        │  │
│                        ╰────────────────────────────────────────────────╯  │
│                        model [effort] · click opens picker                 │
├───────────────────────────────────────────────────────────────────────────┤
│ status bar:  key hints for the current context (↑↓ select · enter …)      │
└───────────────────────────────────────────────────────────────────────────┘
  toasts float top-right (absolute), up to three
```

`<view>` is `chat`, `settings`, `settings / <section>`, `model` or `onboard`.
The header's right side shows the workspace while idle and the spinner +
elapsed seconds + `ctrl+c to cancel` while a turn runs.

The row under the composer box shows the active model (click opens the model
picker) and `queued: N` while messages wait; a configured display name replaces
the model id, and with reasoning effort configured the model reads
`claude-sonnet [medium]`.

## Files

| Path | Purpose |
| --- | --- |
| `src/cli/main.ts` | `cmdAgent`: builds the runtime, owns sessions/turns, wires `TuiActions`, single `mountTui` call. |
| `src/cli/tui/run.tsx` | `mountTui()` / `isTuiAvailable()` — mounts the app via `screen.ts`. |
| `src/cli/tui/screen.ts` | `mountScreen()`: alternate screen, logging silenced, clean destroy (`renderer.closed`). |
| `src/cli/tui/types.ts` | `UiBridge`, `UiEvent`, `TranscriptItem`, `SelectorSpec`, `PermissionPrompt` — the agent ↔ UI contract. |
| `src/cli/tui/TuiHook.ts` | `AgentHook` → `UiEvent`s (stream deltas, reasoning deltas, tool start/end with names, iteration group ids and full output, busy labels); `didStream`. |
| `src/cli/tui/state.ts` | Slices (`TranscriptSlice`, `LiveSlice`, `UiSlice`) + `applyUiEvent` reducer, `appendReplayEntry`, input helpers; live reasoning buffer, thinking items and tool items/groups. |
| `src/cli/tui/replay.ts` | `buildReplayEntries`: persisted session messages → replay entries (reasoning, text, matched tool calls/results). |
| `src/cli/tui/store.ts` | `TuiState` (draft, history, modal queue, permission, message queue, palette, view, toasts), reducers, 33 ms delta coalescing (assistant + reasoning), `askModal` / `answerModal` / `answerPermission`, `useTuiSelector`. |
| `src/cli/tui/actions.ts` | `TuiActions`: the imperative surface `main.ts` hands to the TUI. |
| `src/cli/tui/App.tsx` | Frame, views, keymap, overlays, composer wiring, queue drain, model picker flow, leave flow. |
| `src/cli/tui/commands.ts` | Single command registry (help, autocomplete, palette, submit). |
| `src/cli/tui/leave-flow.ts` | Summarize-on-leave prompt options (`Yes` / `No` / `Never summarize this session`) and decision mapping. |
| `src/cli/tui/palette.ts` | Palette items + fuzzy filter. |
| `src/cli/tui/keymap.ts` | Context hint rows, `fitHints`, timings. |
| `src/cli/tui/model-picker.ts` | Pure grouped `/model` list builder (provider headers + model rows, current selection). |
| `src/cli/tui/theme.ts` | Design tokens (hex sampled from the mockups) + 256/16/`NO_COLOR` resolution. |
| `src/cli/tui/glyphs.ts` | Unicode glyphs + ASCII fallback (`TARANTUL_ASCII`, `TERM=dumb`). |
| `src/cli/tui/markdown.ts` | Markdown → blocks/spans (headings, lists, quotes, fences, GFM tables, inline). |
| `src/cli/tui/table.ts` | Pure GFM table layout: column sizing, width-aware word wrapping, alignment, box-drawing borders. |
| `src/cli/tui/diff.ts` | Line diff for the permission card (`write_file` / `edit_file`). |
| `src/cli/tui/settings/registry.ts` | Declarative settings sections/fields over `SettingsController` (incl. `provider:<name>` detail). |
| `src/cli/tui/settings/model-wizard.ts` | Pure add/edit model draft, step validation, payload mapping and review rows. |
| `src/cli/tui/views/settings.tsx` | Settings view: browse, inline edits, choice modals, validation errors. |
| `src/cli/tui/views/model-wizard.tsx` | Full-screen step-by-step Add/Edit model wizard. |
| `src/cli/tui/onboarding.ts` | Curated providers + lookups for the wizard. |
| `src/cli/tui/views/onboard.tsx` | Onboarding view, standalone `OnboardingScreen`, `runOnboardingTui`. |
| `src/cli/tui/components/*` | `frame` (header/status/start/too-small), `transcript` (items + live, collapsible thinking blocks, box-drawn markdown tables, tool groups and expandable tool results), `composer` (input + autocomplete), `modal`, `palette`, `permission`, `toasts`. |
| `src/cli/tui/fixture.tsx` | Scripted demo with no provider/network (`bun run tui:fixture`). |
| `src/cli/render.ts` | Non-TUI output: `printResponse` / `printProgress` / drag-and-drop markdown ANSI (used by `-m` and pipes). |

## Data flow

```
agent runner ──AgentHook──▶ TuiHook ──UiEvent──▶ UiBridge ──▶ store.pushEvent
                                                                │  (33 ms delta coalescing,
                                                                │   flush before other events)
                                                                ▼
                                                             tuiReduce ──▶ views (App, Async external store)

user key / mouse ─▶ App keymap + command registry ─▶ TuiActions ─▶ main.ts (turns, sessions, settings)
permission         ─▶ { t: "permission", prompt }  ─▶ store.permission ─▶ PermissionCard ─▶ answer("yes"|"always"|"no")
selectors          ─▶ askModal(store, spec)        ─▶ store.modal (queue) ─▶ Modal ─▶ answerModal(index|null)
```

- `UiEvent`s are additive: `assistant-delta/end`, `reasoning-delta`,
  `tool-start/end` (with raw `name`, `group` on start, full `output` on end),
  `notice`, `alert`, `busy`, `replay`, `clear`, plus `permission`.
- `main.ts` owns turns (`runTurnTui`), persistence, memory consolidation,
  session switching/deletion and provider rebuilds (`SettingsController`
  hooks); the TUI owns every screen and prompt.
- The leaving flow (summarize-on-leave) is TUI-driven and only runs on `/exit`
  and session switches (`/sessions` / `Ctrl+O`): `hasPendingSummary()` →
  summarize modal (`Yes` / `No` / `Never summarize this session`, Esc = No) →
  `summarizeSession()` / `skipSummary()` / `neverSummarizeSession()` →
  `switchSession(key)` or exit. `/new` silently runs `skipSummary()` (fallback
  title + save) without prompting, and double Ctrl+C quits without the prompt.
  `Never summarize this session` persists `metadata.neverSummarize = true` on
  the session, so `hasPendingSummary()` stays false for it across future
  switches/exits and app restarts.
- On teardown `store.dispose()` answers a pending permission with `no` and a
  pending modal with `null` so a tool call or selector can never hang.

## State

- `TranscriptSlice` (finalized items, `nextId`, `generation`) and `LiveSlice`
  (streaming text, running tools, `busy`, `busyLabel`) live in `state.ts` and
  are updated by `applyUiEvent`.
- `TuiState` in `store.ts` adds the composer draft, history cursor, modal +
  modal queue, inline permission (+ timestamp for the Enter guard), queued
  messages, palette, toasts, `view` and scroll `follow`.
- Subscriptions use `useTuiSelector` so typing does not re-render the
  transcript in large sessions; `Transcript` is memoized and subscribes only to
  its own slices.

## Commands, keys, palette

`commands.ts` is the single registry (`/new`, `/sessions`, `/delete`, `/model`,
`/effort`, `/status`, `/usage`, `/settings`, `/stop`, `/exit`, `/help`);
autocomplete, `/help`, submit and the palette all read from it. Every command is
`local` (answered by the TUI through `TuiActions`); non-command input goes to
`actions.submit`, which runs the router for unknown slashes and otherwise
starts a chat turn. `/exit` (alias `/quit`) runs the summarize-on-leave prompt
when the current session has pending turns and then quits.

`/effort` sets reasoning effort for the active model: bare `/effort` opens a
picker with the model's allowed effort variants (`reasoningVariants`: `none`,
`low`, `medium`, `high`, `xhigh`, `max`; all six by default) with the current
level marked; `/effort <none|low|medium|high|xhigh|max>` applies directly. It
writes the active model's per-model override when the model is configured,
otherwise the global `agents.defaults.reasoningEffort`, shows `Reasoning
effort: <level>` as an alert and refreshes the composer/start/status label.

Slash commands are never echoed into the transcript and leave no transcript
items: local command output (`/help`, `/status`, `/usage`) and command/action
feedback (`No saved sessions yet.`, `Model: provider/id`, session
switched/deleted, `Stopped.`, router responses) are shown as top-right alerts
(`{ t: "alert" }` / `push-toast`). Alerts support multi-line text; multi-line
command alerts stay 12 s, other info toasts 4 s, and error toasts persist until
clicked. Plain chat lines still echo as `❯` user messages and go to the model;
commands stay in input history for recall.

| Key | Action |
| --- | --- |
| `Enter` | submit; in autocomplete: run highlighted command; in modal: choose |
| `Ctrl+J` / paste | newline (paste arrives as one chunk) |
| `Tab` | complete slash command / autocomplete |
| `Ctrl+P` | command palette (fuzzy, hotkeys on the right) |
| `Ctrl+N` / `Ctrl+O` | new session / switch session |
| `Ctrl+,` | settings view |
| `Ctrl+X` | drop the last queued message |
| `Esc` | close top layer (modal → popup → toast), then stop the response |
| `Ctrl+C` | stop the turn; twice within 1.5 s quits without the summarize prompt; in a modal resolves+quits |
| `/exit` | summarize-on-leave prompt (if pending) then quit |
| `PgUp` / `PgDn` / `End` | scroll transcript / follow again |
| `↑` / `↓` | history when the cursor is on the first/last draft line |

Busy turns: messages wait in a queue (`queued: N` on the row under the
composer) and drain when the turn ends. Settings sections: `↑↓`/`j`/`k`,
`Enter`, `Esc`; inline secret fields mask input (`•`), paste is accepted.

## Settings

`settings/registry.ts` describes sections (`root`, `tools`, `generation`,
`providers`, `provider:<name>`, `api`, `agent`, `skills`, `usage`, `advanced`)
as rows with a `display` and an optional edit: `toggle`, `text` (optionally
`masked`), `number` (optionally `nullable`), `choice`, `action`, `back`, or
`opens` a child section. The view applies edits through `SettingsController` so
every change is schema-validated and persisted; a rejected value keeps the row
in edit mode, turns the panel border to `error` and shows the reason under the
field.

**Providers.** The provider list puts configured providers first (non-empty API
key, configured models, or a custom `apiBase`), then a muted horizontal divider
row that keyboard navigation skips, then the remaining providers in registry
order. Enter on a provider row opens `provider:<name>`: the masked API
key field, one row per configured model (label = display name or id, right side
= id/overrides or `inherit defaults`), `Add model…`, and `Back`. Enter on a
model row opens the wizard prefilled to edit that entry.

**Model Configurations.** The root `Model Configurations` row summarizes the
configured providers/models and opens the settings model configuration manager
for configuration only — it never switches the active model. The manager lists
providers (providers with models first, then all remaining registry providers,
with model counts); choosing a provider opens its model list (`Add model…` at
the end). Selecting an existing model opens the edit wizard prefilled instead
of activating it, and saving or cancelling returns to the refreshed model list.
The `/model` command and clicking the composer model name open a single
grouped `Select model` overlay: each configured provider is a non-selectable
header (`secondary`, bold) followed directly by its models (display name with
the technical id as detail); the active model is preselected and marked
`(current)`. Choosing a model row switches the active model; provider headers
are skipped by arrow keys/wheel and ignored by Enter/click. Model labels use
the display name with the technical id as the right-hand detail.

**Model wizard.** Full-screen overlay (`views/model-wizard.tsx`) with its own
header/status bar so the settings view keeps its section stack underneath. Steps:
Model ID (required, unique per provider) → Display name (optional) →
Multimodality (`text` locked on by default, `image` / `video` / `audio`
toggled with space) → Reasoning variants (multi-select
none/low/medium/high/xhigh/max, space toggles) → Reasoning effort
(`inherit` / `none` / supported variants) → Max tokens → Context window →
Temperature (blank optional numbers inherit `agents.defaults`) → Review. Esc
goes back a step (cancels at step 1); errors turn the border to `error` and are
shown inline. Saving calls `SettingsController.addModel` / `updateModel`
(`ModelConfig` fields `displayName`, `modalities`, `reasoningEffort`,
`reasoningVariants`, plus the existing generation overrides); editing preserves
unmanaged fields and renaming the active model updates `agents.defaults.model`.
`modalities` is always normalized to include `text` (the UI cannot disable it);
omitted means text only. At runtime `image` and `video` gate their respective
pipelines: without them, attachments and matching tool/channel output are
replaced with text placeholders instead of being sent to the model. Display
names are shown in the composer, start screen, `/status`, settings and model
lists while API calls always use the model id.

## Permission prompt

`PermissionRequest` (agent tools) optionally carries the raw `args`; guards
forward them for `exec`, `write_file`, `edit_file`, `read_file`, `list_dir`.
`main.ts` emits `{ t: "permission", prompt }`; the card renders inline at the
end of the transcript with a warning border, `Allow <tool>?`, the command or
path, a diff for `write_file`/`edit_file` (`+`/`-` on diff backgrounds) and
Yes / Yes, and don't ask again this session / No. Esc = No, clicking outside
does nothing, and Enter is ignored for the first 300 ms.

## Markdown tables

GFM pipe tables in assistant replies render as box-drawn tables instead of raw
`|` lines. `parseMarkdown` recognises a header row containing `|` followed by
a separator row (`| :--- | ---: |`); cell splitting respects escaped `\|` and
pipes inside backtick code spans, inline emphasis/code/links are parsed inside
cells, short rows are padded and extra cells dropped.

`layoutTable` (`tui/table.ts`) is pure layout returning styled span lines:
columns size to their widest cell and shrink (widest first) to fit the
terminal width, cells word-wrap while preserving inline styles, alignment comes
from the separator (`left`/`center`/`right`), headers are bold `primary`, and
borders are box-drawing glyphs in `muted`. The transcript renders it via
`TableBlock`, which reads `useTerminalDimensions()` and wraps to `width - 6`.

## Tool calls

Tool rows are collapsed by default: `▸ [✓] read_file` (or `▸ [×] read_file`
for failures). Clicking a row expands its full result (`ToolEvent.output`,
newlines preserved, clipped to `maxToolResultChars`); clicking again collapses
it. `ToolEvent.detail` stays as the 120-character one-line summary used as a
fallback when no full output exists.

- Parallel tool calls from the same model iteration share a group id
  (`TuiHook` emits `group: "iter:<n>"` on `tool-start`). Consecutive tool items
  with the same group render as one collapsible block:
  `▸ N tool calls[ · running][ · K failed]`, collapsed by default. Expanding
  the group shows its individually collapsed tool rows. A single tool call
  renders standalone (no group wrapper).
- Running tools live in the live region (grouped while more than one runs) and
  become regular tool rows/groups when they finish.
- Session resume: `buildReplayEntries()` (`tui/replay.ts`) matches each
  persisted assistant message's `tool_calls` with its `role: "tool"` results
  and attaches them as `ReplayEntry.tools`; replay creates collapsed tool rows
  with a shared group id, so tool calls survive session switching and exiting/
  re-entering the CLI.

## Thinking blocks

When the model streams reasoning — OpenAI-compatible `reasoning_content` /
`reasoning` / `reasoning_details` deltas or Anthropic `thinking_delta` events —
the TUI shows a collapsible `▸ thinking...` block above the answer (or before
the tool card for a tool-calling iteration). It is collapsed by default;
clicking anywhere on the block toggles between `▸ thinking...` (hidden) and
`▾ thinking...` (its text, dimmed and indented).

- Providers pass reasoning through `ChatStreamOptions.onReasoningDelta`; the
  runner forwards it to `AgentHook.onReasoning`; `TuiHook` emits
  `{ t: "reasoning-delta", text }` and falls back to
  `responseReasoningText(ctx.response)` when a provider returns
  `reasoningContent` / `reasoningDetails` / `thinkingBlocks` without streaming
  deltas.
- Live reasoning accumulates in `LiveSlice.reasoning` (coalesced with
  assistant deltas in 33 ms frames) and is rendered in the live region; on
  `assistant-end` or `tool-start` it flushes into a `thinking` transcript item
  before the assistant text/tool. Stopping mid-reasoning keeps the partial
  thinking block.
- Session messages persist `reasoning_content`, `reasoning_details`,
  `thinking_blocks` and provider extras (`thought_signature`, `extra_content`);
  `buildReplayEntries` carries that reasoning into `ReplayEntry.reasoning`
  (and tool results into `ReplayEntry.tools`), and replaying a session recreates
  the collapsed thinking items and tool rows/groups.
- Request sanitization in `openai_compat.ts` is provider-aware: reasoning
  metadata and provider extras are replayed to gateways/reasoning providers
  (OpenRouter, DeepSeek, MiniMax, Gemini, other gateways) while strict
  OpenAI-style APIs only receive the base message keys. Nested `tool_calls`
  metadata (e.g. Gemini `extra_content.google.thought_signature`) always
  round-trips.

## Design system

- Tokens in `theme.ts` are sampled from `refactoring-docs/design/*.png`
  (`background #090B0D`, `surface #111719`, `border #244548`, `primary
  #6BDAE1`, `secondary #75D3CE`, `on-surface #E5F3F4`, `muted #779698`,
  `warning #E9A56C`, `error #EE7465`, `success #9CC876`). Components never
  hardcode a colour.
- 256-colour and 16-colour terminals get indexed colours
  (`detectColorDepth`); `NO_COLOR` drops colour and relies on attributes
  (inverse selection) and glyphs. `TARANTUL_ASCII=1` swaps glyphs for ASCII
  fallbacks.
- Timings: spinner 80 ms (`TARANTUL_REDUCED_MOTION=1` → static), stream flush
  33 ms, toast lifetime 4 s (multi-line command alerts 12 s, errors persist),
  double-Ctrl+C window 1.5 s.

## Performance

- `Transcript` is memoized, subscribes through selectors and its items are
  memoized by identity; streaming updates only re-render the live region.
- Measured with `bench/tui-render.bench.ts` (PTY, keystroke → redraw):
  2-message session ≈ 3 ms, 2000-message session ≈ 3–9 ms median/p95
  (before memoization: ~98 ms); first frame ≈ 440–600 ms after spawn.
- `bench/tui.bench.ts` measures the pure reducer (1000 deltas ≈ 0.4 ms).

## Testing

- `tests/state.test.ts` — slices, `applyUiEvent` (incl. reasoning/thinking
  flushing, tool groups/output, replay tools), input helpers.
- `tests/tui.test.ts` — theme, keymap, commands, formatters, markdown, store
  (queue, modal queue, permission, toasts, alerts, palette, reasoning
  coalescing, `TuiHook` reasoning/tools, replay builder).
- `tests/settings-registry.test.ts` — settings sections/fields/edits against a
  real `SettingsController`, provider detail, model wizard helpers, onboarding
  helpers.
- `tests/settings.test.ts` — `SettingsController` (incl. model add/update and
  display names) + `maskKey`.
- `bun run tui:fixture` (`FIXTURE_MODE=start|chat|onboard|perf`) for
  manual/visual checks without a provider.

## Terminal safety and gotchas

- OpenTUI restores mouse tracking, raw mode and the alternate screen on
  destroy and on SIGINT/SIGTERM/SIGHUP/…; `onExit` waits for `renderer.closed`
  before the process exits. Logging is silenced for the mount lifetime.
- `<scrollbox>` reserves a 2-column gutter even with the scrollbar hidden; the
  transcript leaves `paddingRight` at 0 so the gutter is its right padding and
  text aligns with the composer border.
- `textarea.setText()` parks the cursor at offset 0 — helpers reset it to the
  end after history recall / tab completion.
- `Ctrl+M` is indistinguishable from Enter (both CR); don't bind it.
- Expanded state and transcript are rendered in full; a 2000-message session is
  kept fast by memoization rather than windowing.
