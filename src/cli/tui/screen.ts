import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import type { ReactNode } from "react";
import { getLogLevel, setLogLevel } from "../../utils/logger.js";
import { palette } from "./theme.js";

export interface ScreenHandle {
  waitUntilExit: () => Promise<void>;
  unmount: () => void;
}

/**
 * Mount an arbitrary tree in the alternate screen and hand it an `exit`
 * callback. Creating the renderer silences logging for its lifetime so a
 * stray log line cannot land in the middle of a frame. `exit` destroys the
 * renderer and waits for `renderer.closed`, which restores mouse tracking,
 * raw mode and the main screen before `waitUntilExit()` resolves.
 */
export async function mountScreen(render: (exit: () => void) => ReactNode): Promise<ScreenHandle> {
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
    createRoot(renderer).render(render(onExit));
  } catch (error) {
    onExit();
    throw error;
  }

  return { waitUntilExit: () => exited, unmount: onExit };
}
