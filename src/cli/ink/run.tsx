import { withFullScreen } from "fullscreen-ink";
import { render } from "ink";
import { getLogLevel, setLogLevel } from "../../utils/logger.js";
import { App, type AppProps } from "./App.js";

export interface InkHandle {
  waitUntilExit: () => Promise<void>;
  unmount: () => void;
}

/**
 * Mount the Ink agent UI and return a handle to await/unmount it.
 *
 * In interactive TTY mode: uses fullscreen-ink to switch to the alternate
 * screen buffer (vim/htop style) so the chat content never leaks into the
 * terminal scrollback, and a fixed layout with inline scroll is possible.
 *
 * In non-interactive / piped mode (CI, one-shot -m flag, stdout redirect):
 * falls back to the classic Ink render() so those flows stay unaffected.
 */
export function mountApp(props: AppProps): InkHandle {
  const isInteractive = process.stdin.isTTY && process.stdout.isTTY;

  if (isInteractive) {
    // While Ink owns the alternate screen, any log write (even to stderr)
    // would land on top of a rendered frame and desynchronise line accounting.
    // Silence logging for the lifetime of the mounted app, then restore.
    const previousLevel = getLogLevel();
    setLogLevel("silent");
    let restored = false;
    const restoreLogs = (): void => {
      if (restored) return;
      restored = true;
      setLogLevel(previousLevel);
    };

    const fs = withFullScreen(<App {...props} />, {
      // We manage exit ourselves (exit/quit, Ctrl-C) so Ink's default Ctrl-C
      // handling doesn't race with our quit path.
      exitOnCtrlC: false,
    });

    // start() switches to the alternate screen and renders the tree; await it
    // inside waitUntilExit so callers never observe the pre-start instance.
    const started = fs.start().catch((error: unknown) => {
      restoreLogs();
      throw error;
    });

    return {
      waitUntilExit: async () => {
        try {
          await started;
          await (fs.waitUntilExit() as Promise<void>);
        } finally {
          restoreLogs();
        }
      },
      unmount: () => {
        // fullscreen-ink restores the terminal automatically on exit via
        // useApp().exit(). Manual unmount is a last-resort safety net.
        try {
          fs.instance?.unmount();
        } finally {
          restoreLogs();
        }
      },
    };
  }

  // Non-interactive fallback — plain Ink render (no alternate screen).
  const instance = render(<App {...props} />, { exitOnCtrlC: false });
  return {
    waitUntilExit: () => instance.waitUntilExit() as Promise<void>,
    unmount: () => instance.unmount(),
  };
}
