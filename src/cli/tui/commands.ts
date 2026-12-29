/**
 * Single command registry. The autocomplete popup, the help list and (from M2)
 * the command palette all read from here, so they can never drift apart.
 * Order is the order shown by `/help`.
 */

export interface CommandDef {
  /** Stable id for action wiring. */
  id: string;
  /** Slash form typed by the user and shown in the lists. */
  slash: string;
  /** One short line: autocomplete, help, palette. */
  description: string;
  /** Extra spellings accepted on submit but never listed. */
  aliases: readonly string[];
  /** True when the TUI answers the command itself; false delegates to main.ts. */
  local: boolean;
  /** Search keywords for the palette. */
  keywords: readonly string[];
}

export const COMMANDS: readonly CommandDef[] = [
  {
    id: "new",
    slash: "/new",
    description: "start a new chat",
    aliases: [],
    local: true,
    keywords: ["session", "chat"],
  },
  {
    id: "sessions",
    slash: "/sessions",
    description: "list & switch chats",
    aliases: [],
    local: true,
    keywords: ["resume", "history"],
  },
  {
    id: "delete",
    slash: "/delete",
    description: "delete a saved chat",
    aliases: [],
    local: true,
    keywords: ["remove", "session"],
  },
  {
    id: "model",
    slash: "/model",
    description: "switch model",
    aliases: [],
    local: true,
    keywords: ["provider"],
  },
  {
    id: "effort",
    slash: "/effort",
    description: "set reasoning effort",
    aliases: [],
    local: true,
    keywords: ["reasoning", "thinking", "effort"],
  },
  {
    id: "status",
    slash: "/status",
    description: "model & session status",
    aliases: [],
    local: true,
    keywords: ["info"],
  },
  {
    id: "usage",
    slash: "/usage",
    description: "token usage & cost",
    aliases: [],
    local: true,
    keywords: ["tokens", "cost"],
  },
  {
    id: "settings",
    slash: "/settings",
    description: "provider, model & options",
    aliases: ["/config"],
    local: true,
    keywords: ["config", "options"],
  },
  {
    id: "stop",
    slash: "/stop",
    description: "cancel the running task",
    aliases: [],
    local: true,
    keywords: ["cancel", "abort"],
  },
  {
    id: "exit",
    slash: "/exit",
    description: "quit tarantul",
    aliases: ["/quit"],
    local: true,
    keywords: ["quit", "close"],
  },
  {
    id: "help",
    slash: "/help",
    description: "show help",
    aliases: [],
    local: true,
    keywords: ["commands"],
  },
];

/**
 * Commands matching the current input for autocomplete. Returns [] unless the
 * input is a bare slash-token (starts with "/", no space yet) — a space means
 * the command already has arguments, so suggestions stop.
 */
export function filterCommands(input: string): CommandDef[] {
  const trimmed = input.trimStart();
  if (!trimmed.startsWith("/") || /\s/.test(trimmed)) return [];
  const q = trimmed.toLowerCase();
  return COMMANDS.filter((c) => c.slash.startsWith(q));
}

/** Exact command for a submitted line (slash form or alias, case-insensitive). */
export function findCommand(line: string): CommandDef | null {
  const q = line.trim().toLowerCase();
  for (const c of COMMANDS) {
    if (c.slash === q || c.aliases.includes(q)) return c;
  }
  return null;
}
