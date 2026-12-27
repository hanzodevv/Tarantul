/** @jsxImportSource @opentui/react */
import { truncateToWidth } from "../../../utils/text.js";
import { glyphs } from "../glyphs.js";
import type { Toast } from "../store.js";
import { palette } from "../theme.js";

/**
 * Toasts in the top-right corner: at most three, info with a border frame,
 * errors with an error frame. Clicking one dismisses it.
 */
export function Toasts({
  toasts,
  width,
  onDismiss,
}: {
  toasts: readonly Toast[];
  width: number;
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  const maxText = Math.max(12, Math.min(72, width - 10));
  return (
    <box position="absolute" right={2} top={1} flexDirection="column" alignItems="flex-end">
      {toasts.map((toast) => {
        const failed = toast.tone === "error";
        return (
          <box
            key={toast.id}
            border
            borderStyle="rounded"
            borderColor={failed ? palette.error : palette.border}
            backgroundColor={palette.surface}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
            marginBottom={1}
            onMouseDown={() => onDismiss(toast.id)}
          >
            {toast.text.split("\n").map((line, i) => {
              const shown = truncateToWidth(line, maxText);
              return (
                <text key={`${i}:${shown}`} fg={failed ? palette.error : palette.onSurface}>
                  {shown.length > 0 ? shown : " "}
                </text>
              );
            })}
          </box>
        );
      })}
    </box>
  );
}

/** Right-aligned "↓ new messages" row shown while the user is scrolled up. */
export function NewMessagesHint({ onJump }: { onJump: () => void }) {
  return (
    <box height={1} flexShrink={0} flexDirection="row" justifyContent="flex-end" paddingRight={2}>
      <text fg={palette.secondary} onMouseDown={onJump}>
        {`${glyphs.upDown === "↑↓" ? "↓" : "v"} new messages`}
      </text>
    </box>
  );
}
