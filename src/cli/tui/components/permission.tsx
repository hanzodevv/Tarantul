/** @jsxImportSource @opentui/react */
import { readFileSync } from "node:fs";
import { useMemo } from "react";
import { type DiffLine, buildPermissionDiff } from "../diff.js";
import { glyphs } from "../glyphs.js";
import type { PermissionPrompt } from "../store.js";
import { palette } from "../theme.js";
import type { PermDecision } from "../types.js";

/** Options of the permission prompt, in this order (chat-permission.png). */
export const PERMISSION_DECISIONS: readonly { decision: PermDecision; label: string }[] = [
  { decision: "yes", label: "Yes" },
  { decision: "always", label: "Yes, and don't ask again this session" },
  { decision: "no", label: "No" },
];

export const PERMISSION_OPTION_COUNT = PERMISSION_DECISIONS.length;

function readFileSafe(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function DiffView({ lines }: { lines: readonly DiffLine[] }) {
  return (
    <box flexDirection="column" flexShrink={0}>
      {lines.map((line, i) => {
        const added = line.kind === "add";
        const removed = line.kind === "del";
        const bg = added ? palette.diffAddBg : removed ? palette.diffDelBg : palette.surface;
        const sign = added ? "+" : removed ? "-" : " ";
        const signColor = added ? palette.success : removed ? palette.error : palette.muted;
        return (
          <box key={`${i}:${line.kind}:${line.text}`} height={1} backgroundColor={bg}>
            <text>
              <span fg={signColor}>{sign}</span>
              <span
                fg={added || removed ? palette.onSurface : palette.muted}
              >{` ${line.text}`}</span>
            </text>
          </box>
        );
      })}
    </box>
  );
}

/**
 * Permission prompt shown inline at the end of the transcript while the agent
 * waits for an answer (chat-permission.png): warning border, title
 * `Allow <tool>?`, the action in muted, an optional diff for write_file /
 * edit_file, then Yes / Yes, and don't ask again this session / No.
 * Esc means No; clicking outside does nothing.
 */
export function PermissionCard({
  prompt,
  index,
  onChoose,
}: {
  prompt: PermissionPrompt;
  index: number;
  onChoose: (decision: PermDecision) => void;
}) {
  const diff = useMemo(() => {
    if (prompt.tool !== "write_file" && prompt.tool !== "edit_file") return null;
    return buildPermissionDiff(prompt.tool, prompt.args, readFileSafe, prompt.action);
  }, [prompt]);

  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2} marginBottom={1}>
      <box
        border
        borderStyle="rounded"
        borderColor={palette.warning}
        backgroundColor={palette.surface}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
      >
        <text fg={palette.warning} attributes={palette.bold}>
          {`Allow ${prompt.tool}?`}
        </text>
        <text fg={palette.muted}>{prompt.action}</text>
        {diff ? (
          <box flexDirection="column" flexShrink={0}>
            <box height={1} />
            <DiffView lines={diff.lines} />
            {diff.hidden > 0 ? (
              <text fg={palette.muted}>
                {`… ${diff.hidden} more line${diff.hidden === 1 ? "" : "s"}`}
              </text>
            ) : null}
            <box height={1} />
          </box>
        ) : null}
        {PERMISSION_DECISIONS.map((option, i) => {
          const selected = i === index;
          const emphasis = selected && palette.monochrome ? palette.inverse : 0;
          return (
            <box
              key={option.decision}
              height={1}
              backgroundColor={selected && !palette.monochrome ? palette.primary : palette.surface}
              onMouseDown={() => onChoose(option.decision)}
            >
              <text fg={selected ? palette.onPrimary : palette.onSurface} attributes={emphasis}>
                {`${selected ? `${glyphs.prompt} ` : "  "}${option.label}`}
              </text>
            </box>
          );
        })}
      </box>
    </box>
  );
}
