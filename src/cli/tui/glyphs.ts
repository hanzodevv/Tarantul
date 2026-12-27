/**
 * Glyphs used across the TUI, with ASCII fallbacks for terminals that cannot
 * render the Unicode set (`TARANTUL_ASCII=1` or `TERM=dumb`).
 */

export interface Glyphs {
  /** Wordmark marker in the header. */
  brand: string;
  /** Input prompt and selected-row marker. */
  prompt: string;
  /** Spinner frames while the agent works. */
  spinner: readonly string[];
  /** Tool card states. */
  ok: string;
  err: string;
  run: string;
  /** Tree elbow for a tool card's detail line. */
  tree: string;
  /** Attention marker (permission prompts, warnings). */
  warn: string;
  /** Key legend arrows. */
  upDown: string;
  /** Collapsible block markers (collapsed / expanded). */
  chevronRight: string;
  chevronDown: string;
}

const UNICODE: Glyphs = {
  brand: "◆",
  prompt: "❯",
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  ok: "✓",
  err: "×",
  run: "⚙",
  tree: "└",
  warn: "!",
  upDown: "↑↓",
  chevronRight: "▸",
  chevronDown: "▾",
};

const ASCII: Glyphs = {
  brand: "*",
  prompt: ">",
  spinner: ["-", "\\", "|", "/"],
  ok: "ok",
  err: "x",
  run: "~",
  tree: "\\",
  warn: "!",
  upDown: "up/down",
  chevronRight: ">",
  chevronDown: "v",
};

export function createGlyphs(ascii: boolean): Glyphs {
  return ascii ? ASCII : UNICODE;
}

function preferAscii(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env["TARANTUL_ASCII"] !== undefined && env["TARANTUL_ASCII"] !== "") return true;
  return env["TERM"] === "dumb";
}

/** Process-wide glyph set. */
export const glyphs: Glyphs = createGlyphs(preferAscii());
