/**
 * Line diff for the permission modal: `write_file` shows old vs new content,
 * `edit_file` applies `old_text -> new_text` to the file on disk first and
 * diffs the result. Pure: the caller supplies the file reader.
 */

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

export interface PermissionDiff {
  lines: DiffLine[];
  /** Lines past the display cap. */
  hidden: number;
}

const CONTEXT = 2;
const MAX_LCS_CELLS = 400_000;

/** LCS line diff with common prefix/suffix trimming; unchanged lines become context. */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.length === 0 ? [] : oldText.split("\n");
  const b = newText.length === 0 ? [] : newText.split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out: DiffLine[] = [];
  for (const text of a.slice(Math.max(0, start - CONTEXT), start)) out.push({ kind: "ctx", text });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length > 0 || midB.length > 0) {
    if (midA.length * midB.length <= MAX_LCS_CELLS) {
      out.push(...lcsDiff(midA, midB));
    } else {
      for (const text of midA) out.push({ kind: "del", text });
      for (const text of midB) out.push({ kind: "add", text });
    }
  }

  for (const text of a.slice(endA, Math.min(a.length, endA + CONTEXT)))
    out.push({ kind: "ctx", text });
  return out;
}

function lcsDiff(a: readonly string[], b: readonly string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);
  const at = (i: number, j: number): number => dp[i * stride + j] ?? 0;

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * stride + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "ctx", text: a[i] ?? "" });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      out.push({ kind: "del", text: a[i] ?? "" });
      i++;
    } else {
      out.push({ kind: "add", text: b[j] ?? "" });
      j++;
    }
  }
  while (i < n) {
    out.push({ kind: "del", text: a[i] ?? "" });
    i++;
  }
  while (j < m) {
    out.push({ kind: "add", text: b[j] ?? "" });
    j++;
  }
  return out;
}

/**
 * Build the diff to show with a permission prompt. Returns null when the tool
 * is neither write_file nor edit_file, or when the arguments are unusable.
 * `actionPath` is the resolved target path (the prompt's `action` for fs tools).
 */
export function buildPermissionDiff(
  tool: string,
  args: Record<string, unknown> | undefined,
  readFile: (path: string) => string | null,
  actionPath?: string,
  maxLines = 12,
): PermissionDiff | null {
  if (!args) return null;

  let before: string;
  let after: string;

  if (tool === "write_file") {
    const content = args["content"];
    if (typeof content !== "string") return null;
    before = (actionPath ? readFile(actionPath) : null) ?? "";
    after = content;
  } else if (tool === "edit_file") {
    const oldText = args["old_text"];
    const newText = args["new_text"];
    if (typeof oldText !== "string" || typeof newText !== "string") return null;
    const existing = actionPath ? readFile(actionPath) : null;
    if (existing?.includes(oldText)) {
      before = existing;
      after =
        args["replace_all"] === true
          ? existing.split(oldText).join(newText)
          : existing.replace(oldText, newText);
    } else {
      // File unreadable or the snippet is not in it: diff the snippet itself.
      before = oldText;
      after = newText;
    }
  } else {
    return null;
  }

  const all = diffLines(before, after);
  return { lines: all.slice(0, maxLines), hidden: Math.max(0, all.length - maxLines) };
}
