/**
 * Legacy import path. The command registry now lives in `cli/tui/commands.ts`;
 * this adapter keeps the `{ name, description }` shape the Ink UI and its tests
 * expect until the legacy UI is removed (M4).
 */
import { COMMANDS, filterCommands as filterCommandDefs } from "../tui/commands.js";

export interface SlashCommand {
  name: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = COMMANDS.map((c) => ({
  name: c.slash,
  description: c.description,
}));

export function filterCommands(input: string): SlashCommand[] {
  return filterCommandDefs(input).map((c) => ({ name: c.slash, description: c.description }));
}
