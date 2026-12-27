import { RGBA, TextAttributes } from "@opentui/core";

/**
 * Design tokens for the cyan Tarantul TUI.
 *
 * Hex values are sampled from the design mockups in `refactoring-docs/design/`
 * (they differ slightly from the table in `refactoring-docs/DESIGN.md`, e.g.
 * primary `#2EDDE3` there vs `#6BDAE1` in the mockups — the mockups win).
 * The 256-color and 16-color fallbacks follow the DESIGN.md table.
 *
 * Components must never hardcode a colour: they read the {@link palette}
 * created here, which already degrades for 256-color, 16-color and `NO_COLOR`
 * terminals.
 */

/** Colour value accepted by every OpenTUI renderable. */
export type ColorInput = string | RGBA;

/** How many colours the terminal can show. */
export type ColorDepth = "truecolor" | "256" | "16" | "none";

interface TokenSpec {
  /** 24-bit value used on truecolor terminals. */
  hex: string;
  /** xterm-256 nearest index. */
  ansi256: number;
  /** Basic ANSI index (0-15). */
  ansi16: number;
}

const token = (hex: string, ansi256: number, ansi16: number): TokenSpec => ({
  hex,
  ansi256,
  ansi16,
});

export const tokens = {
  background: token("#090B0D", 232, 0),
  surface: token("#111719", 233, 0),
  border: token("#244548", 237, 8),
  primary: token("#6BDAE1", 44, 14),
  onPrimary: token("#090B0D", 232, 0),
  secondary: token("#75D3CE", 80, 6),
  onSurface: token("#E5F3F4", 255, 15),
  muted: token("#779698", 66, 7),
  warning: token("#E9A56C", 215, 3),
  error: token("#EE7465", 203, 1),
  success: token("#9CC876", 113, 2),
  /** Diff backgrounds; the 256 indexes stay distinct where the hexes collapse. */
  diffAddBg: token("#10251A", 22, 0),
  diffDelBg: token("#2A1416", 52, 0),
} as const;

export type TokenName = keyof typeof tokens;

/** Which token colours each logo row (start-screen.png: top rows brighter). */
export const LOGO_ROW_TOKENS: readonly TokenName[] = [
  "primary",
  "primary",
  "primary",
  "secondary",
  "secondary",
  "secondary",
];

/** Detect the terminal's colour depth from the environment. */
export function detectColorDepth(env: NodeJS.ProcessEnv = process.env): ColorDepth {
  const noColor = env["NO_COLOR"];
  if (noColor !== undefined && noColor !== "") return "none";

  const force = env["FORCE_COLOR"];
  if (force !== undefined && force !== "") {
    if (force === "0" || force === "false") return "none";
    if (force === "1" || force === "true") return "16";
    if (force === "2") return "256";
    return "truecolor";
  }

  if (/truecolor|24bit/i.test(env["COLORTERM"] ?? "")) return "truecolor";
  if (
    ["iTerm.app", "WezTerm", "ghostty", "vscode", "Hyper", "Tabby"].includes(
      env["TERM_PROGRAM"] ?? "",
    )
  ) {
    return "truecolor";
  }
  const term = env["TERM"] ?? "";
  if (/kitty|alacritty|direct/i.test(term)) return "truecolor";
  if (term === "dumb") return "none";
  if (/256color/.test(term)) return "256";
  return "16";
}

/** One token as a colour the renderer understands, at the given depth. */
export function resolveToken(name: TokenName, depth: ColorDepth, role: "fg" | "bg"): ColorInput {
  const spec = tokens[name];
  switch (depth) {
    case "truecolor":
      return spec.hex;
    case "256":
      return RGBA.fromIndex(spec.ansi256);
    case "16":
      return RGBA.fromIndex(spec.ansi16);
    default:
      // `NO_COLOR`: no colour at all; states are carried by attributes and glyphs.
      return role === "fg" ? RGBA.defaultForeground() : RGBA.defaultBackground();
  }
}

export interface Palette {
  depth: ColorDepth;
  /** True when no colour is available and states rely on attributes/glyphs. */
  monochrome: boolean;
  background: ColorInput;
  surface: ColorInput;
  border: ColorInput;
  primary: ColorInput;
  onPrimary: ColorInput;
  secondary: ColorInput;
  onSurface: ColorInput;
  muted: ColorInput;
  warning: ColorInput;
  error: ColorInput;
  success: ColorInput;
  diffAddBg: ColorInput;
  diffDelBg: ColorInput;
  /** Attribute bit masks (`TextAttributes`). */
  bold: number;
  dim: number;
  italic: number;
  underline: number;
  strike: number;
  inverse: number;
}

export function createPalette(depth: ColorDepth): Palette {
  return {
    depth,
    monochrome: depth === "none",
    background: resolveToken("background", depth, "bg"),
    surface: resolveToken("surface", depth, "bg"),
    border: resolveToken("border", depth, "fg"),
    primary: resolveToken("primary", depth, "fg"),
    onPrimary: resolveToken("onPrimary", depth, "fg"),
    secondary: resolveToken("secondary", depth, "fg"),
    onSurface: resolveToken("onSurface", depth, "fg"),
    muted: resolveToken("muted", depth, "fg"),
    warning: resolveToken("warning", depth, "fg"),
    error: resolveToken("error", depth, "fg"),
    success: resolveToken("success", depth, "fg"),
    diffAddBg: resolveToken("diffAddBg", depth, "bg"),
    diffDelBg: resolveToken("diffDelBg", depth, "bg"),
    bold: TextAttributes.BOLD,
    dim: TextAttributes.DIM,
    italic: TextAttributes.ITALIC,
    underline: TextAttributes.UNDERLINE,
    strike: TextAttributes.STRIKETHROUGH,
    inverse: TextAttributes.INVERSE,
  };
}

/** Process-wide palette. Resolved once from the environment. */
export const palette: Palette = createPalette(detectColorDepth());

/** Hex for a token, for logs and tests that assert the truecolor values. */
export function tokenHex(name: TokenName): string {
  return tokens[name].hex;
}

/** xterm-256 index for a token (exported for tests). */
export function tokenAnsi256(name: TokenName): number {
  return tokens[name].ansi256;
}
