/**
 * Block wordmark from the design mockups: ANSI Shadow letterforms for
 * "TARANTUL" with the outline closed under both T bars (the first T is the
 * only difference from plain figlet output, see refactoring-docs/design/
 * start-screen.png). Six terminal rows, one column per character.
 */
export const LOGO_LINES: readonly string[] = [
  "████████╗ █████╗ ██████╗  █████╗ ███╗   ██╗████████╗██╗   ██╗██╗     ",
  "╚══██╔══╝██╔══██╗██╔══██╗██╔══██╗████╗  ██║╚══██╔══╝██║   ██║██║     ",
  "   ██║   ███████║██████╔╝███████║██╔██╗ ██║   ██║   ██║   ██║██║     ",
  "   ██║   ██╔══██║██╔══██╗██╔══██║██║╚██╗██║   ██║   ██║   ██║██║     ",
  "   ██║   ██║  ██║██║  ██║██║  ██║██║ ╚████║   ██║   ╚██████╔╝███████╗",
  "   ╚═╝   ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝   ╚═╝    ╚═════╝ ╚══════╝",
];

/** Display width of the widest logo row, in terminal cells. */
export const LOGO_WIDTH = 69;

/** Rows of the logo, without a height budget: the caller decides. */
export const LOGO_HEIGHT = LOGO_LINES.length;
