/** @jsxImportSource @opentui/react */
import type { ScrollBoxRenderable } from "@opentui/core";
import { type RefObject, memo, useEffect, useMemo, useState } from "react";
import { glyphs } from "../glyphs.js";
import { type MdBlock, type MdColor, type MdSpan, parseMarkdown } from "../markdown.js";
import type { LiveSlice } from "../state.js";
import { type TuiStore, useTuiSelector } from "../store.js";
import { type ColorInput, palette } from "../theme.js";
import type { TranscriptItem } from "../types.js";

/** Block cursor painted at the end of streaming text (response-stop.png). */
const STREAM_CURSOR = "▌";

function mdColor(color: MdColor | undefined, dimmed: boolean): ColorInput {
  if (dimmed) return palette.muted;
  switch (color) {
    case "primary":
      return palette.primary;
    case "secondary":
      return palette.secondary;
    case "muted":
      return palette.muted;
    case "success":
      return palette.success;
    case "warning":
      return palette.warning;
    case "error":
      return palette.error;
    default:
      return palette.onSurface;
  }
}

function spanAttributes(span: MdSpan): number {
  let attrs = 0;
  if (span.bold) attrs |= palette.bold;
  if (span.italic) attrs |= palette.italic;
  if (span.underline) attrs |= palette.underline;
  if (span.strike) attrs |= palette.strike;
  return attrs;
}

function SpanLine({ spans, dimmed }: { spans: readonly MdSpan[]; dimmed: boolean }) {
  if (spans.length === 0) return <box height={1} flexShrink={0} />;
  return (
    <text>
      {spans.map((span, i) => (
        <span
          key={`${i}:${span.text}`}
          fg={mdColor(span.color, dimmed)}
          attributes={spanAttributes(span)}
        >
          {span.text}
        </span>
      ))}
    </text>
  );
}

type CodeBlockData = Extract<MdBlock, { kind: "code" }>;

/** Fenced code: surface background, language label in the top-right corner. */
function CodeBlock({ block, dimmed }: { block: CodeBlockData; dimmed: boolean }) {
  return (
    <box
      flexDirection="column"
      flexShrink={0}
      backgroundColor={palette.surface}
      paddingLeft={1}
      paddingRight={1}
    >
      {block.lang ? (
        <box height={1} flexDirection="row" justifyContent="flex-end">
          <text fg={palette.muted}>{block.lang}</text>
        </box>
      ) : null}
      {block.lines.map((line, i) => (
        <text key={`${i}:${line}`} fg={dimmed ? palette.muted : palette.onSurface}>
          {line.length > 0 ? line : " "}
        </text>
      ))}
    </box>
  );
}

function Markdown({
  text,
  dimmed,
  streaming,
}: {
  text: string;
  dimmed: boolean;
  streaming?: boolean | undefined;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const last = blocks.length - 1;
  return (
    <box flexDirection="column" flexShrink={0}>
      {blocks.map((block, i) => {
        if (block.kind === "code") {
          return <CodeBlock key={`${i}:code:${block.lang}`} block={block} dimmed={dimmed} />;
        }
        const spans =
          streaming && i === last
            ? [...block.spans, { text: STREAM_CURSOR, color: "primary" as const }]
            : block.spans;
        return (
          <SpanLine key={`${i}:text:${block.spans[0]?.text ?? ""}`} spans={spans} dimmed={dimmed} />
        );
      })}
    </box>
  );
}

function UserLine({ text, dimmed }: { text: string; dimmed: boolean }) {
  return (
    <text>
      <span fg={dimmed ? palette.muted : palette.primary}>{glyphs.prompt}</span>
      <span fg={dimmed ? palette.muted : palette.onSurface}>{` ${text}`}</span>
    </text>
  );
}

/**
 * Collapsible model reasoning: collapsed to a single `thinking...` row by
 * default; clicking anywhere on the block toggles its text.
 */
function ThinkingBlock({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const arrow = expanded ? glyphs.chevronDown : glyphs.chevronRight;
  return (
    <box flexDirection="column" flexShrink={0} onMouseDown={() => setExpanded((value) => !value)}>
      <text fg={palette.muted}>{`${arrow} thinking...`}</text>
      {expanded ? (
        <box flexDirection="column" flexShrink={0} paddingLeft={2}>
          {text.split("\n").map((line, i) => (
            <text key={`${i}:${line}`} fg={palette.muted}>
              {line.length > 0 ? line : " "}
            </text>
          ))}
        </box>
      ) : null}
    </box>
  );
}

function AssistantBlock({
  text,
  meta,
  dimmed,
  streaming,
}: {
  text: string;
  meta: string;
  dimmed: boolean;
  streaming?: boolean | undefined;
}) {
  return (
    <box flexDirection="column" flexShrink={0}>
      <text>
        <span fg={dimmed ? palette.muted : palette.primary} attributes={palette.bold}>
          {`${glyphs.brand} tarantul`}
        </span>
        {meta ? <span fg={palette.muted}>{` ${meta}`}</span> : null}
      </text>
      <Markdown text={text} dimmed={dimmed} streaming={streaming} />
    </box>
  );
}

/** `[✓] name` + `└ detail`; the whole card turns red when the tool failed. */
function ToolCard({
  name,
  status,
  detail,
  dimmed,
}: {
  name: string;
  status: "ok" | "err" | "run";
  detail?: string;
  dimmed: boolean;
}) {
  const failed = status === "err";
  const glyphColor = dimmed
    ? palette.muted
    : status === "ok"
      ? palette.success
      : status === "err"
        ? palette.error
        : palette.secondary;
  const labelColor = dimmed ? palette.muted : failed ? palette.error : palette.onSurface;
  const glyph =
    status === "ok" ? `[${glyphs.ok}]` : status === "err" ? `[${glyphs.err}]` : glyphs.run;

  return (
    <box flexDirection="column" flexShrink={0}>
      <text>
        <span fg={glyphColor}>{glyph}</span>
        <span fg={labelColor} attributes={palette.bold}>
          {` ${name}`}
        </span>
      </text>
      {detail ? (
        <text fg={dimmed ? palette.muted : failed ? palette.error : palette.muted}>
          {`  ${glyphs.tree} ${detail}`}
        </text>
      ) : null}
    </box>
  );
}

const ItemView = memo(function ItemView({
  item,
  dimmed,
}: {
  item: TranscriptItem;
  dimmed: boolean;
}) {
  switch (item.kind) {
    case "user":
      return <UserLine text={item.text} dimmed={dimmed} />;
    case "thinking":
      return <ThinkingBlock text={item.text} />;
    case "assistant": {
      const meta = item.model ? `${item.model} · ${item.time}` : "";
      return <AssistantBlock text={item.text} meta={meta} dimmed={dimmed} />;
    }
    case "tool":
      return (
        <ToolCard
          name={item.name}
          status={item.ok ? "ok" : "err"}
          detail={item.detail}
          dimmed={dimmed}
        />
      );
    case "notice":
      return (
        <text fg={dimmed ? palette.muted : item.tone === "error" ? palette.error : palette.muted}>
          {item.text}
        </text>
      );
    case "output":
      return (
        <box flexDirection="column" flexShrink={0}>
          {item.lines.map((line, i) => (
            <text key={`${i}:${line}`} fg={palette.muted}>
              {line.length > 0 ? line : " "}
            </text>
          ))}
        </box>
      );
  }
});

/** Running tools, streaming reasoning and the assistant text, in that order. */
function LiveRegion({ live, dimmed }: { live: LiveSlice; dimmed: boolean }) {
  if (live.tools.length === 0 && !live.assistant && !live.reasoning) return null;
  return (
    <box flexDirection="column" flexShrink={0}>
      {live.reasoning ? (
        <box flexDirection="column" flexShrink={0} marginBottom={live.assistant ? 0 : 1}>
          <ThinkingBlock text={live.reasoning} />
        </box>
      ) : null}
      {live.tools.map((tool) => (
        <box key={tool.id} flexDirection="column" flexShrink={0} marginBottom={1}>
          <ToolCard name={tool.name} status="run" dimmed={dimmed} />
        </box>
      ))}
      {live.assistant ? (
        <box flexDirection="column" flexShrink={0} marginBottom={1}>
          <AssistantBlock text={live.assistant} meta="" dimmed={dimmed} streaming />
        </box>
      ) : null}
    </box>
  );
}

/**
 * Scrollable transcript. Every block is auto-height so wrapped text grows
 * instead of clipping; the scrollbar is hidden and its reserved gutter doubles
 * as the right padding, which keeps the text edge aligned with the composer.
 */
export const Transcript = memo(function Transcript({
  store,
  scrollRef,
  dimmed,
}: {
  store: TuiStore;
  scrollRef: RefObject<ScrollBoxRenderable | null>;
  dimmed: boolean;
}) {
  // Narrow subscriptions: typing in the composer changes `draft` every
  // keystroke, and a 2000-message session must not re-render its transcript
  // for that. Selectors return slice references that keep their identity.
  const transcript = useTuiSelector(store, (s) => s.transcript);
  const live = useTuiSelector(store, (s) => s.live);
  const follow = useTuiSelector(store, (s) => s.follow);
  const items = transcript.items;

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-follow on every content change
  useEffect(() => {
    if (!follow) return;
    scrollRef.current?.scrollTo(Number.POSITIVE_INFINITY);
  }, [follow, items, live, scrollRef]);

  return (
    <box flexGrow={1} minHeight={0} paddingLeft={2}>
      <scrollbox
        ref={scrollRef}
        style={{
          flexGrow: 1,
          width: "100%",
          height: "100%",
          verticalScrollbarOptions: { visible: false },
        }}
      >
        {items.map((item) => (
          <box
            key={item.id}
            flexDirection="column"
            flexShrink={0}
            marginBottom={item.kind === "thinking" ? 0 : 1}
          >
            <ItemView item={item} dimmed={dimmed} />
          </box>
        ))}
        <LiveRegion live={live} dimmed={dimmed} />
      </scrollbox>
    </box>
  );
});
