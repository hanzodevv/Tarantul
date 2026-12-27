/** @jsxImportSource @opentui/react */
import type { MouseEvent as OtuiMouseEvent, ScrollBoxRenderable } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/react";
import { type RefObject, memo, useEffect, useMemo, useState } from "react";
import { glyphs } from "../glyphs.js";
import { type MdBlock, type MdColor, type MdSpan, parseMarkdown } from "../markdown.js";
import type { LiveSlice } from "../state.js";
import { type TuiStore, useTuiSelector } from "../store.js";
import { layoutTable } from "../table.js";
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

type TableBlockData = Extract<MdBlock, { kind: "table" }>;

/** GFM table drawn with box borders, wrapped to the terminal width. */
function TableBlock({ block, dimmed }: { block: TableBlockData; dimmed: boolean }) {
  const { width } = useTerminalDimensions();
  const lines = useMemo(() => layoutTable(block, Math.max(20, width - 6)), [block, width]);
  return (
    <box flexDirection="column" flexShrink={0}>
      {lines.map((spans, i) => (
        <SpanLine key={`${i}:${spans[0]?.text ?? ""}`} spans={spans} dimmed={dimmed} />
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
        if (block.kind === "table") {
          return (
            <TableBlock
              key={`${i}:table:${block.header[0]?.[0]?.text ?? ""}`}
              block={block}
              dimmed={dimmed}
            />
          );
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

interface ToolRow {
  id: string | number;
  name: string;
  status: "ok" | "err" | "run";
  output?: string | undefined;
}

type ToolTranscriptItem = Extract<TranscriptItem, { kind: "tool" }>;

type TranscriptBlock =
  | { kind: "item"; item: TranscriptItem }
  | { kind: "tool-group"; id: number; tools: ToolRow[] };

function toToolRow(item: ToolTranscriptItem): ToolRow {
  return {
    id: item.id,
    name: item.name,
    status: item.ok ? "ok" : "err",
    output: item.output ?? item.detail,
  };
}

/**
 * Collapsible tool row: `▸ [✓] read_file` by default; clicking expands the
 * full result text. Failed rows turn error-colored.
 */
function ToolCard({ name, status, output, dimmed }: ToolRow & { dimmed: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const failed = status === "err";
  const running = status === "run";
  const canExpand = !running && Boolean(output);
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
  const arrow = canExpand ? (expanded ? glyphs.chevronDown : glyphs.chevronRight) : " ";
  const lines = canExpand && expanded ? (output ?? "").split("\n") : [];
  const contentColor = dimmed ? palette.muted : failed ? palette.error : palette.muted;

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      onMouseDown={(event: OtuiMouseEvent) => {
        event.stopPropagation();
        if (canExpand) setExpanded((value) => !value);
      }}
    >
      <text>
        <span fg={palette.muted}>{`${arrow} `}</span>
        <span fg={glyphColor}>{glyph}</span>
        <span fg={labelColor} attributes={palette.bold}>
          {` ${name}`}
        </span>
      </text>
      {lines.length > 0 ? (
        <box flexDirection="column" flexShrink={0} paddingLeft={2}>
          {lines.map((line, i) => (
            <text key={`${i}:${line}`} fg={contentColor}>
              {`${i === 0 ? glyphs.tree : " "} ${line.length > 0 ? line : " "}`}
            </text>
          ))}
        </box>
      ) : null}
    </box>
  );
}

/** Collapsible group of tool calls from one parallel batch. */
const ToolGroup = memo(function ToolGroup({
  tools,
  dimmed,
}: {
  tools: readonly ToolRow[];
  dimmed: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const failedCount = tools.filter((tool) => tool.status === "err").length;
  const running = tools.some((tool) => tool.status === "run");
  const arrow = expanded ? glyphs.chevronDown : glyphs.chevronRight;
  const parts = [`${tools.length} tool call${tools.length === 1 ? "" : "s"}`];
  if (running) parts.push("running");
  if (failedCount > 0) parts.push(`${failedCount} failed`);
  const headerColor = dimmed
    ? palette.muted
    : failedCount > 0
      ? palette.error
      : running
        ? palette.secondary
        : palette.muted;

  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        height={1}
        onMouseDown={(event: OtuiMouseEvent) => {
          event.stopPropagation();
          setExpanded((value) => !value);
        }}
      >
        <text fg={headerColor}>{`${arrow} ${parts.join(" · ")}`}</text>
      </box>
      {expanded ? (
        <box flexDirection="column" flexShrink={0} paddingLeft={2}>
          {tools.map((tool) => (
            <ToolCard
              key={tool.id}
              id={tool.id}
              name={tool.name}
              status={tool.status}
              output={tool.output}
              dimmed={dimmed}
            />
          ))}
        </box>
      ) : null}
    </box>
  );
});

function groupTranscriptItems(items: readonly TranscriptItem[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let i = 0;
  while (i < items.length) {
    const current = items[i];
    if (!current) {
      i++;
      continue;
    }
    if (current.kind !== "tool") {
      blocks.push({ kind: "item", item: current });
      i++;
      continue;
    }
    const tools: ToolRow[] = [toToolRow(current)];
    let j = i + 1;
    while (j < items.length) {
      const next = items[j];
      if (!next || next.kind !== "tool") break;
      if (current.group !== undefined) {
        if (next.group !== current.group) break;
      } else if (next.group !== undefined) {
        break;
      }
      tools.push(toToolRow(next));
      j++;
    }
    if (tools.length >= 2) {
      blocks.push({ kind: "tool-group", id: current.id, tools });
    } else {
      blocks.push({ kind: "item", item: current });
    }
    i = j;
  }
  return blocks;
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
    case "tool": {
      const row = toToolRow(item);
      return (
        <ToolCard
          id={row.id}
          name={row.name}
          status={row.status}
          output={row.output}
          dimmed={dimmed}
        />
      );
    }
    case "notice":
      return (
        <text fg={dimmed ? palette.muted : item.tone === "error" ? palette.error : palette.muted}>
          {item.text}
        </text>
      );
  }
});

/** Running tools, streaming reasoning and the assistant text, in that order. */
function LiveRegion({ live, dimmed }: { live: LiveSlice; dimmed: boolean }) {
  if (live.tools.length === 0 && !live.assistant && !live.reasoning) return null;
  const runningRows: ToolRow[] = live.tools.map((tool) => ({
    id: tool.id,
    name: tool.name,
    status: "run",
  }));
  return (
    <box flexDirection="column" flexShrink={0}>
      {live.reasoning ? (
        <box flexDirection="column" flexShrink={0} marginBottom={live.assistant ? 0 : 1}>
          <ThinkingBlock text={live.reasoning} />
        </box>
      ) : null}
      {runningRows.length > 0 ? (
        <box flexDirection="column" flexShrink={0} marginBottom={1}>
          {runningRows.length === 1 && runningRows[0] ? (
            <ToolCard
              id={runningRows[0].id}
              name={runningRows[0].name}
              status="run"
              dimmed={dimmed}
            />
          ) : (
            <ToolGroup tools={runningRows} dimmed={dimmed} />
          )}
        </box>
      ) : null}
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
  const blocks = useMemo(() => groupTranscriptItems(items), [items]);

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
        {blocks.map((block) =>
          block.kind === "tool-group" ? (
            <box key={`group:${block.id}`} flexDirection="column" flexShrink={0} marginBottom={1}>
              <ToolGroup tools={block.tools} dimmed={dimmed} />
            </box>
          ) : (
            <box
              key={block.item.id}
              flexDirection="column"
              flexShrink={0}
              marginBottom={block.item.kind === "thinking" ? 0 : 1}
            >
              <ItemView item={block.item} dimmed={dimmed} />
            </box>
          ),
        )}
        <LiveRegion live={live} dimmed={dimmed} />
      </scrollbox>
    </box>
  );
});
