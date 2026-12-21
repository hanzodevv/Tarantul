import { Box, Text } from "ink";
import type React from "react";
import { useState } from "react";
import { layout } from "./theme.js";

// ---------------------------------------------------------------------------
// Fixed pinned zones — StatusBar, TipBar
// ---------------------------------------------------------------------------

/**
 * Bottom status bar — workspace path on the left, version on the right.
 * Always rendered as the very last row of the layout.
 */
export function StatusBar({
  left,
  right,
}: {
  left: string;
  right: string;
}): React.ReactElement {
  return (
    <Box
      width="100%"
      backgroundColor={layout.statusBar.bg}
      paddingX={2}
      justifyContent="space-between"
      overflow="hidden"
      flexShrink={0}
      height={1}
    >
      <Box flexShrink={1} minWidth={0} marginRight={1}>
        <Text color={layout.statusBar.highlight} wrap="truncate-end">
          {left}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={layout.statusBar.fg}>{right}</Text>
      </Box>
    </Box>
  );
}

const TIPS: readonly string[] = [
  "Use /model to switch between AI providers",
  "Use /sessions to switch or create chat sessions",
  "Use /new to start a fresh conversation",
  "Use /status to see model and session info",
  "Press ctrl+c to cancel a running task",
  "Use /delete to remove a saved chat",
  "Use /usage to see token usage and cost",
];

/**
 * A randomly-chosen tip shown between the keyboard-hints row and the
 * status bar. The tip is picked once on mount and stays stable.
 */
export function TipBar(): React.ReactElement {
  const [tip] = useState(() => TIPS[Math.floor(Math.random() * TIPS.length)] ?? TIPS[0]!);
  return (
    <Box paddingX={2} width="100%" overflow="hidden" flexShrink={0} height={1}>
      <Text color={layout.tipBar.dot}>{"● "}</Text>
      <Text color={layout.tipBar.label} bold>
        {"Tip "}
      </Text>
      <Box flexShrink={1} minWidth={0}>
        <Text color={layout.tipBar.text} wrap="truncate-end">
          {tip}
        </Text>
      </Box>
    </Box>
  );
}
