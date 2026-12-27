/** @jsxImportSource @opentui/react */
import { useTerminalDimensions } from "@opentui/react";
import { useEffect, useState } from "react";
import { modelLabel } from "../format.js";
import { glyphs } from "../glyphs.js";
import { type Hint, SPINNER_MS, fitHints, isReducedMotion } from "../keymap.js";
import { LOGO_LINES } from "../logo.js";
import { LOGO_ROW_TOKENS, palette } from "../theme.js";

/** Horizontal padding of every frame row, in cells. */
export const PAD = 2;

function spinnerFrame(): string {
  const frames = glyphs.spinner;
  if (frames.length === 0) return "";
  if (isReducedMotion()) return frames[2] ?? frames[0] ?? "";
  return frames[Math.floor(Date.now() / SPINNER_MS) % frames.length] ?? "";
}

/**
 * One row: `◆ tarantul <view>` on the left, workspace on the right. While the
 * agent works the right side becomes the spinner, the elapsed seconds and the
 * cancel hint (chat-permission.png).
 */
export function Header({
  view,
  workspace,
  busySince,
}: {
  view: string;
  workspace: string;
  busySince: number | null;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (busySince === null) return;
    const id = setInterval(() => setTick((t) => t + 1), SPINNER_MS);
    return () => clearInterval(id);
  }, [busySince]);
  // `tick` only exists to re-render while busy; the values below read the clock.
  void tick;

  const busy = busySince !== null;
  const seconds = busy ? Math.max(0, Math.floor((Date.now() - busySince) / 1000)) : 0;

  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        height={1}
        flexDirection="row"
        justifyContent="space-between"
        backgroundColor={palette.surface}
        paddingLeft={PAD}
        paddingRight={PAD}
      >
        <text>
          <span fg={palette.primary} attributes={palette.bold}>
            {`${glyphs.brand} tarantul`}
          </span>
          <span fg={palette.onSurface}>{` ${view}`}</span>
        </text>
        {busy ? (
          <text fg={palette.secondary}>{`${spinnerFrame()} ${seconds}s · ctrl+c to cancel`}</text>
        ) : (
          <text fg={palette.muted}>{workspace}</text>
        )}
      </box>
      <box height={1} border={["bottom"]} borderColor={palette.border} />
    </box>
  );
}

/** Bottom row: context key legend, `key` in secondary bold, label in muted. */
export function StatusBar({ hints }: { hints: readonly Hint[] }) {
  const { width } = useTerminalDimensions();
  const visible = fitHints(hints, Math.max(0, width - PAD * 2));

  return (
    <box flexDirection="column" flexShrink={0}>
      <box height={1} border={["top"]} borderColor={palette.border} />
      <box
        height={1}
        flexDirection="row"
        backgroundColor={palette.surface}
        paddingLeft={PAD}
        paddingRight={PAD}
      >
        <text>
          {visible.flatMap((hint, i) => [
            i > 0 ? (
              <span key={`gap-${hint.key}`} fg={palette.muted}>
                {"  "}
              </span>
            ) : null,
            <span key={`key-${hint.key}`} fg={palette.secondary} attributes={palette.bold}>
              {hint.key}
            </span>,
            hint.label ? (
              <span key={`label-${hint.key}`} fg={palette.muted}>
                {` ${hint.label}`}
              </span>
            ) : null,
          ])}
        </text>
      </box>
    </box>
  );
}

/**
 * Empty session: the block wordmark, version and model, and one hint line
 * (start-screen.png). Below 30 rows the wordmark collapses to a single line.
 */
export function StartView({
  version,
  model,
  reasoningEffort = null,
  displayName = null,
  rows,
}: {
  version: string;
  model: string;
  reasoningEffort?: string | null;
  displayName?: string | null;
  rows: number;
}) {
  const showLogo = rows >= 30;
  return (
    <box flexGrow={1} flexDirection="column" justifyContent="center" alignItems="center">
      {showLogo ? (
        <box flexDirection="column" alignItems="center">
          {LOGO_LINES.map((line, i) => (
            <text key={`${i}:${line}`} fg={palette[LOGO_ROW_TOKENS[i] ?? "primary"]}>
              {line}
            </text>
          ))}
        </box>
      ) : (
        <text fg={palette.primary} attributes={palette.bold}>
          {`${glyphs.brand} tarantul`}
        </text>
      )}
      <box height={1} />
      <text>
        <span fg={palette.primary} attributes={palette.bold}>
          {`v${version}`}
        </span>
        <span fg={palette.muted}>{` · ${modelLabel(model, reasoningEffort, displayName)}`}</span>
      </text>
      <box height={1} />
      <text fg={palette.muted}>memory that sticks: /help, /sessions, /model</text>
    </box>
  );
}

/** Terminal smaller than the layout's floor: ask for more room. */
export function TooSmall({ width, height }: { width: number; height: number }) {
  return (
    <box flexGrow={1} flexDirection="column" justifyContent="center" alignItems="center">
      <text fg={palette.onSurface}>Enlarge the window</text>
      <text fg={palette.muted}>{`${width}×${height} — tarantul needs at least 80×24`}</text>
    </box>
  );
}
