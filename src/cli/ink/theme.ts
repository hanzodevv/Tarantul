export const tiffany = {
  primary: "#0abab5",
  secondary: "#70e4d5",
  comment: "#5c8d89",
  fg: "#f0faf9",
  selection: "#18302e",
  bg: "#0d1615",
  accent: "#4ecdc4",
  green: "#6bebbf",
  red: "#ff6b6b",
  orange: "#f4a261",
  yellow: "#f1fa8c",
} as const;

// ---------------------------------------------------------------------------
// Semantic layout tokens — each fixed UI zone has its own color set.
// These drive InputBar, StatusBar, TipBar, and the scroll thumb.
// ---------------------------------------------------------------------------

export const layout = {
  /** Bordered input box container. */
  inputBox: {
    bg: "#0f1e1c",
    borderActive: "#2a5a54",
    borderIdle: "#1a3a36",
    placeholder: "#3d6b65",
    cursor: tiffany.primary,
  },
  /** Bottom status bar (workspace + version). */
  statusBar: {
    bg: "#090e0d",
    fg: "#3d6b65",
    highlight: "#5c8d89",
  },
  /** Scroll thumb rendered as right-edge unicode braille/block characters. */
  scrollbar: {
    track: "#0f1e1c",
    thumb: "#2a5a54",
  },
  /** Tip line shown between hints row and status bar. */
  tipBar: {
    dot: "#f4a261",
    label: "#f4a261",
    text: "#5c8d89",
  },
  /** Model/agent badge row inside the input box. */
  badge: {
    pillBg: "#142926",
    pillBorder: "#204440",
    mode: tiffany.primary,
    model: tiffany.fg,
    contextLabel: tiffany.secondary,
  },
  /** Action button pill (Send / Stop / Enter) inside input box. */
  actionButton: {
    sendBg: "#18302e",
    sendFg: tiffany.green,
    stopBg: "#2b1818",
    stopFg: tiffany.orange,
    idleFg: "#3d6b65",
  },
} as const;

// ---------------------------------------------------------------------------
// Layout is flex-driven: the transcript consumes whatever rows remain after
// the pinned zones, so no manual row-budget arithmetic is needed here.
// ---------------------------------------------------------------------------

export const tokens = {
  spacing: {
    px: 2,
    py: 1,
    gap: 1,
  },
  borders: {
    window: {
      borderStyle: "single" as const,
      borderTop: true,
      borderBottom: false,
      borderLeft: false,
      borderRight: false,
      borderColor: tiffany.selection,
    },
    box: {
      borderStyle: "single" as const,
      borderColor: tiffany.selection,
    },
    inputActive: {
      borderStyle: "round" as const,
      borderColor: layout.inputBox.borderActive,
    },
    inputIdle: {
      borderStyle: "round" as const,
      borderColor: layout.inputBox.borderIdle,
    },
  },
} as const;
