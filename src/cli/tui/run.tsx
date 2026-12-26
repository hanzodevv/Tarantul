/** @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { getLogLevel, setLogLevel } from "../../utils/logger.js";
import { App, type TuiProps } from "./App.js";
import { palette } from "./theme.js";

export interface TuiHandle {
  waitUntilExit: () => Promise<void>;
  unmount: () => void;
}

/** OpenTUI's fullscreen renderer needs a terminal on both stdin and stdout. */
export function isTuiAvailable(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

/**
 * Mount the OpenTUI app in the alternate screen buffer.
 *
 * - `exitOnCtrlC: false`: the app owns the double-Ctrl+C quit itself.
 * - Logging is silenced for the lifetime of the renderer so a stray log line
 *   cannot land in the middle of a frame.
 * - `onExit` destroys the renderer with an empty native scene and waits for
 *   `renderer.closed`, which restores mouse tracking, raw mode and the main
 *   screen before the promise resolves.
 */
export async function mountTui(props: Omit<TuiProps, "onExit">): Promise<TuiHandle> {
  const previousLevel = getLogLevel();
  setLogLevel("silent");

  const renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    useMouse: true,
    exitOnCtrlC: false,
    consoleMode: "disabled",
    targetFps: 30,
    backgroundColor: palette.background,
  });

  let settled = false;
  let resolveExit: (() => void) | null = null;
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const onExit = (): void => {
    if (settled) return;
    settled = true;
    renderer.destroy();
    void renderer.closed.then(() => {
      setLogLevel(previousLevel);
      resolveExit?.();
    });
  };

  try {
    createRoot(renderer).render(<App {...props} onExit={onExit} />);
  } catch (error) {
    onExit();
    throw error;
  }

  return { waitUntilExit: () => exited, unmount: onExit };
}
