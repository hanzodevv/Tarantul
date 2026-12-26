# M0 — OpenTUI feasibility spike

Date: 2026-12-26
Branch: `feat/tui-opentui`
Packages: `@opentui/core@0.9.19`, `@opentui/react@0.9.19` (exact pins, added to `package.json`/`bun.lock`).

Environment tested: macOS 15.6 (darwin 24.6.0), x86_64, Bun 1.3.13, React 19.2.7,
tmux 3.8, PTY harness on Bun's `Bun.Terminal`, screen grid rendered with Python `pyte`.

## Verdict

**PASS — proceed with M1 on OpenTUI.**

The native core (`@opentui/core-darwin-x64`, `libopentui.dylib`) loads and renders on this
machine without a build step. Everything the design needs works: alternate-screen fullscreen
frame with per-cell truecolor, rounded borders and panel fills, scrollbox with wheel and
PgUp/PgDn, mouse clicks on rows and modal options, absolute modal overlays, 1..8 line textarea
with bracketed paste, Cyrillic/box-drawing/emoji cell widths, resize, and clean terminal
restore on exit and on SIGTERM/SIGINT.

## How to run

```sh
bun run spikes/opentui/index.tsx          # interactive (Ctrl+Q or Ctrl+C twice to quit)
bun run spikes/opentui/pty.ts <mode>      # headless PTY check: boot|quit|sigterm|sigint|ctrl-c-twice|resize|keys|mouse|paste|dump
python3 spikes/opentui/screen.py /tmp/opentui-stream.bin 120 36   # render the captured PTY stream to a text grid
```

`pty.ts` writes the raw terminal byte stream to `/tmp/opentui-stream.bin` in every mode.
`screen.py` feeds that stream through `pyte` and prints the resulting 120x36 screen.

`spikes/opentui/tsconfig.json` sets `jsxImportSource: "@opentui/react"` for the spike only;
the repo `tsconfig.json` is untouched (spike files are not in its `include`).

## Verified

| Feature | Result |
| --- | --- |
| Boot | `\x1b[?1049h` (alt screen) entered; first bytes ~440 ms after spawn (budget: < 500 ms) |
| Colors | truecolor SGR (`38;2`/`48;2`) with the exact design tokens: bg `#080B0D`, surface `#0F1719`, border `#174649`, primary `#2EDDE3`, muted `#6F9799`, warning `#F4A261`, error `#FF6B6B`, success `#8FCB6B` |
| Frame | header (surface bg + right-aligned workspace), bottom-border divider, transcript, rounded composer with `❯` + placeholder + right model name, status bar with key/label hints |
| Scrollbox | 80 rows; native mouse wheel up/down; PgUp/PgDn via `useKeyboard`; `scrollTo(Infinity)` for follow |
| Mouse | SGR click on a row selects it (bg `#2EDDE3`, fg `#080B0D`); click on a modal option resolves and closes; click outside closes via an absolute backdrop; header click works |
| Modal | absolute overlay, opaque `surface` panel, warning border, selected row primary fill; does not shift the layout underneath |
| Textarea | Cyrillic typing; Enter submits via custom keybinding `{ name: "return", action: "submit" }`; Ctrl+J (linefeed) inserts a newline; grows 1..8 lines then scrolls; state resets on submit |
| Cursor | hardware block cursor: `\x1b[?25h` + DECSCUSR `\x1b[1 q`, positioned inside the textarea (stylable via `renderer.setCursorStyle`/`setCursorColor`) |
| Paste | bracketed paste (`\x1b[200~...\x1b[201~`) arrives in one piece; `usePaste` fires; 12-line paste clamps composer to 8 lines and scrolls to the cursor; nothing is submitted |
| Widths | cell widths match `string-width@8.2.2` and `wcwidth`: Cyrillic 1, box drawing `╭─╮` 1, `✓` 1, emoji `😀`/`🚀` 2 |
| Resize | 120x36 -> 90x28 -> 70x18 -> 120x36; layout adapts, `useTerminalDimensions()` updates |
| Exit (Ctrl+Q, Ctrl+C twice) | exit code 0; restores alt screen (`\x1b[?1049l`), mouse off (`1000l`, `1002l`, `1003l`, `1006l`), bracketed paste off (`2004l`), focus events off (`1004l`), cursor style reset (`\x1b[0 q`), cursor shown |
| External SIGTERM / SIGINT | exit code 0 and the same restore sequences |
| SIGTSTP | OpenTUI installs a `SIGTSTP` handler (`suspend()` -> leave alt screen / mouse off / raw off -> `kill(0, SIGTSTP)` -> `resume()` on continuation). In a tmux pane the process group is orphaned, so SIGTSTP cannot stop it and it resumes immediately without artifacts. Real job-control suspend still needs a manual `Ctrl+Z` / `fg` check in an interactive shell |

`bun run typecheck` and `bun test` (570 pass) stay green. `bun run lint` has the same
pre-existing Biome backlog in `src/` (21 errors, none in `spikes/`); CI treats lint as advisory.

## Findings and constraints for M1

1. **Scrollbox scrollbar gutter.** `<scrollbox>` draws a grey scrollbar by default. Hiding it with
   `verticalScrollbarOptions: { visible: false }` removes the drawing but **still reserves 2 columns**
   on the right. The clean way is to treat the gutter as the transcript's right padding: keep
   `paddingLeft={2}` on the transcript wrapper and no `paddingRight`. Measured: content right edge
   then lands at column 118 of 120, exactly where the composer's right border is.
2. **Auto-height transcript items.** A box with a fixed `height={1}` clips wrapped text. Without a
   fixed height and with `flexShrink={0}`, wrapped lines grow the item and the scrollbox measures
   the new height. Use that for messages and tool cards.
3. **Mouse coordinates.** SGR input is 1-based; `MouseEvent.x`/`y` are 0-based. Wheel is
   `e.scroll.direction` + `e.scroll.delta`; do not attach `onMouseScroll` to the scrollbox if the
   native handling should stay (it works out of the box under the cursor).
4. **No `Ctrl+M` binding.** CR (0x0D) is both Enter and Ctrl+M; only Enter is distinguishable.
   Bind modals to `Ctrl+…` letters that do not collide (spike used Ctrl+T) or `Ctrl+O`/`Ctrl+P`.
5. **Keyboard is global.** `useKeyboard` receives every key even while `<textarea>` is focused
   (PgUp/PgDn worked during typing). A single keymap with an explicit context priority is viable.
   `key.preventDefault()` stops the focused renderable from also handling the key.
6. **Textarea cursor is the terminal cursor**, not a drawn `▌` cell. It is a blinking block by
   default (`\e[1 q`); `renderer.setCursorColor()`/`setCursorStyle()` can match the design.
   `showCursor` is a textarea option (default true).
7. **Status/header overflow.** At 90 and 70 columns the hint row runs out of room and squeezes the
   right side. The real app needs width-aware hint truncation and the `< 80x24` screen instead of
   relying on flex shrink.
8. **Startup is ~440 ms** from PTY spawn to the first byte (includes Bun start, import graph, native
   lib load and the first frame). That is inside the 500 ms budget but close; M1 should keep the
   pre-mount import graph lean and measure again without the harness overhead.
9. **Paste is handled by the textarea**; `usePaste` is the app-level hook to detect a big paste and
   replace it with `[pasted N lines]`. Both fired for the same event.
10. **Exit owns Ctrl+C.** `createCliRenderer({ exitOnCtrlC: false })`; `renderer.destroy()` then
    `await renderer.closed` then `process.exit(0)` is clean. Exit signals (`SIGINT`, `SIGTERM`,
    `SIGQUIT`, `SIGABRT`, `SIGHUP`, `SIGPIPE`, `SIGBREAK`, `SIGBUS`) and SIGTSTP are registered by
    the renderer itself.
11. **Peer dependencies.** `@opentui/react` peers: `react >=19.2.0` (project has 19.2.7), `ws`
    (already present transitively), `react-devtools-core` (optional, not installed, no runtime issue).

## Not verified here (manual checks)

- SSH session and Windows Terminal (no hosts/terminals available in this environment).
- Real interactive `Ctrl+Z` -> `fg` job-control suspend (see SIGTSTP row above).
- Terminal.app / iTerm2 / VS Code terminal rendering of truecolor and DECSCUSR cursor style.
- Long-running streaming throughput and keystroke latency at 30 fps (M1/M4 measurements).
