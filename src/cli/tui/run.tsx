/** @jsxImportSource @opentui/react */
import { App, type TuiProps } from "./App.js";
import { type ScreenHandle, mountScreen } from "./screen.js";

export type TuiHandle = ScreenHandle;

/** OpenTUI's fullscreen renderer needs a terminal on both stdin and stdout. */
export function isTuiAvailable(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

/** Mount the OpenTUI app in the alternate screen buffer. */
export async function mountTui(props: Omit<TuiProps, "onExit">): Promise<TuiHandle> {
  return mountScreen((onExit) => <App {...props} onExit={onExit} />);
}
