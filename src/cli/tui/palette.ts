/**
 * Command palette (Ctrl+P): one fuzzy-filtered list over the CLI actions.
 * Every row runs a slash command, so the palette can never do something the
 * chat cannot.
 */

export interface PaletteItem {
  id: string;
  /** Sentence-case action name shown on the left. */
  title: string;
  /** Right column: a hotkey (`ctrl+o`) or the slash form (`/model`). */
  shortcut: string;
  /** Slash command executed when the item is chosen. */
  command: string;
}

export const PALETTE_ITEMS: readonly PaletteItem[] = [
  { id: "sessions", title: "Switch session", shortcut: "ctrl+o", command: "/sessions" },
  { id: "new", title: "New session", shortcut: "ctrl+n", command: "/new" },
  { id: "model", title: "Change model", shortcut: "/model", command: "/model" },
  { id: "effort", title: "Reasoning effort", shortcut: "/effort", command: "/effort" },
  { id: "delete", title: "Delete session", shortcut: "/delete", command: "/delete" },
  { id: "settings", title: "Settings", shortcut: "ctrl+,", command: "/settings" },
  { id: "status", title: "Show status", shortcut: "/status", command: "/status" },
  { id: "usage", title: "Show usage", shortcut: "/usage", command: "/usage" },
  { id: "stop", title: "Stop task", shortcut: "/stop", command: "/stop" },
  { id: "help", title: "Show help", shortcut: "/help", command: "/help" },
  { id: "exit", title: "Exit", shortcut: "/exit", command: "/exit" },
];

/**
 * Subsequence fuzzy score (`null` = no match). Word starts and a prefix match
 * score higher, consecutive characters score higher than scattered ones.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 0;
  const target = text.toLowerCase();
  let score = 0;
  let from = 0;
  for (const ch of q) {
    const idx = target.indexOf(ch, from);
    if (idx < 0) return null;
    score += idx === from ? 2 : 1;
    if (idx === 0 || target[idx - 1] === " ") score += 5;
    from = idx + 1;
  }
  return score;
}

/** Palette rows for a query, best match first; an empty query keeps the order. */
export function filterPalette(query: string): PaletteItem[] {
  const q = query.trim();
  if (q.length === 0) return [...PALETTE_ITEMS];
  const scored: { item: PaletteItem; score: number; index: number }[] = [];
  PALETTE_ITEMS.forEach((item, index) => {
    const score = fuzzyScore(q, `${item.title} ${item.command}`);
    if (score !== null) scored.push({ item, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.item);
}
