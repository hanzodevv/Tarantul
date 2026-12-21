import { Box, type DOMElement, useBoxMetrics } from "ink";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type React from "react";

/**
 * WindowedList — manual windowing for Ink transcripts.
 *
 * Only renders items whose position is within `[firstVisible - overscan,
 * lastVisible + overscan]` rows of the current scroll offset. The remaining
 * items are replaced with `<Box height={N} />` spacer rows so the visible
 * geometry stays correct.
 *
 * Layout is flex-driven: the list fills whatever height its parent gives it
 * (flexGrow + minHeight 0) and uses `useBoxMetrics` to react to its own
 * measured viewport size — including resizes and sibling layout changes such
 * as an opening command menu. Item heights are measured via each item's own
 * box metrics and cached per (item key, width), so a width change never reuses
 * stale wrapped heights.
 */

export interface WindowedListProps {
  /** The full item list, in chronological order. */
  items: readonly unknown[];
  /** Stable React key for each item. Used for the height cache. */
  itemKey: (item: unknown, index: number) => string;
  /** Initial estimate of each item's row count. Refined after measurement. */
  estimatedHeight?: number;
  /** Fallback viewport height until the list has been measured. */
  viewportHeight?: number;
  /** Extra rows rendered above/below the visible range. Default 6. */
  overscan?: number;
  /** Render one item. Called only for items in the visible window. */
  renderItem: (item: unknown, index: number) => React.ReactNode;
  /** Controlled scroll offset (positive = content scrolled up). */
  scrollOffset: number;
  onScroll?: (offset: number) => void;
  onContentHeightChange?: (height: number, previousHeight: number) => void;
  /** Reports the measured (or fallback) viewport height so the scrollbar can
   *  use the same geometry the list actually renders with. */
  onViewportHeightChange?: (height: number) => void;
  /** When true, content is not clipped — useful for debugging layout. */
  debug?: boolean;
}

export interface WindowedListRef {
  scrollBy: (delta: number) => void;
  scrollTo: (offset: number) => void;
  scrollToTop: () => void;
  scrollToBottom: () => void;
  getScrollOffset: () => number;
  getContentHeight: () => number;
  getViewportHeight: () => number;
  getBottomOffset: () => number;
  remeasure: () => void;
}

/** Compute visible [first, last] indices using cumulative offsets + per-item heights. */
export function visibleRange(
  offsets: readonly number[],
  heights: readonly number[],
  viewportTop: number,
  viewportHeight: number,
): { first: number; last: number } {
  if (offsets.length === 0) return { first: 0, last: -1 };
  let first = 0;
  for (let i = 0; i < offsets.length; i++) {
    const top = offsets[i] ?? 0;
    const h = heights[i] ?? 0;
    if (top + h > viewportTop) {
      first = i;
      break;
    }
  }
  let last = first;
  for (let i = first; i < offsets.length; i++) {
    const top = offsets[i] ?? 0;
    const h = heights[i] ?? 0;
    if (top + h > viewportTop + viewportHeight) {
      last = Math.max(first, i - 1);
      break;
    }
    last = i;
  }
  return { first, last };
}

function sumHeights(heights: readonly number[], count: number, fallback: number): number {
  let total = 0;
  for (let i = 0; i < count; i++) total += heights[i] ?? fallback;
  return total;
}

function buildOffsets(heights: readonly number[], count: number, fallback: number): number[] {
  const offsets = new Array<number>(count);
  let acc = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = acc;
    acc += heights[i] ?? fallback;
  }
  return offsets;
}

function heightCacheKey(key: string, width: number): string {
  return `${key}\u0000${width}`;
}

interface MeasuredItemProps {
  itemKey: string;
  width: number;
  onMeasure: (key: string, width: number, height: number) => void;
  children: React.ReactNode;
}

/**
 * One mounted item. Uses its own box metrics so height changes caused by text
 * wrapping, resizes, or terminal-width changes are reported automatically, and
 * the ref callback is stable for the lifetime of the item.
 */
const MeasuredItem = memo(function MeasuredItem({
  itemKey,
  width,
  onMeasure,
  children,
}: MeasuredItemProps): React.ReactElement {
  const ref = useRef<DOMElement | null>(null);
  const metrics = useBoxMetrics(ref);

  useEffect(() => {
    if (!metrics.hasMeasured || metrics.height <= 0) return;
    onMeasure(itemKey, width > 0 ? width : metrics.width, metrics.height);
  }, [itemKey, width, metrics.hasMeasured, metrics.width, metrics.height, onMeasure]);

  return (
    <Box ref={ref} flexShrink={0} width="100%" flexDirection="column">
      {children}
    </Box>
  );
});

/**
 * The non-generic implementation. We erase the generic at the boundary so
 * `forwardRef` can type-check cleanly without `forwardRef` overload juggling.
 * The type-safe wrapper below restores the generic for callers.
 */
function WindowedListImpl(
  props: WindowedListProps,
  ref: React.Ref<WindowedListRef>,
): React.ReactElement {
  const {
    items,
    itemKey,
    estimatedHeight = 3,
    viewportHeight = 10,
    overscan = 6,
    renderItem,
    scrollOffset,
    onScroll,
    onContentHeightChange,
    onViewportHeightChange,
    debug = false,
  } = props;

  // -------------------------------------------------------------------------
  // Refs for the imperative API + measurement.
  // -------------------------------------------------------------------------
  const viewportNodeRef = useRef<DOMElement | null>(null);
  const itemHeightsRef = useRef<Map<string, number>>(new Map());
  const scrollOffsetRef = useRef<number>(scrollOffset);
  const prevTotalRef = useRef<number>(0);
  const prevWidthRef = useRef<number>(0);

  // Bump counter — incremented when measurement changes require a re-render.
  const [version, setVersion] = useState(0);

  // The viewport box is measured reactively: updates on resize AND whenever a
  // sibling (menu, selector, live region) changes this list's available height.
  const viewportMetrics = useBoxMetrics(viewportNodeRef);
  const effectiveViewport = viewportMetrics.hasMeasured
    ? Math.max(0, viewportMetrics.height)
    : Math.max(0, viewportHeight);
  const viewportWidth = viewportMetrics.hasMeasured ? viewportMetrics.width : 0;

  // -------------------------------------------------------------------------
  // Heights + offsets. Re-derived whenever the items reference, width, or the
  // bump counter changes (measurement triggers a bump).
  // -------------------------------------------------------------------------
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is bumped after item measurements to re-derive heights.
  const { heights, offsets, totalHeight } = useMemo(() => {
    const h = new Array<number>(items.length);
    for (let i = 0; i < items.length; i++) {
      const key = itemKey(items[i], i);
      h[i] = itemHeightsRef.current.get(heightCacheKey(key, viewportWidth)) ?? estimatedHeight;
    }
    const o = buildOffsets(h, items.length, estimatedHeight);
    return { heights: h, offsets: o, totalHeight: sumHeights(h, items.length, estimatedHeight) };
  }, [items, version, viewportWidth, itemKey, estimatedHeight]);

  // A width change invalidates wrapped heights for every item, including the
  // off-screen ones whose cached entries are not re-measured in place.
  useLayoutEffect(() => {
    if (viewportWidth <= 0) return;
    if (prevWidthRef.current !== 0 && prevWidthRef.current !== viewportWidth) {
      itemHeightsRef.current.clear();
      setVersion((v) => v + 1);
    }
    prevWidthRef.current = viewportWidth;
  }, [viewportWidth]);

  // -------------------------------------------------------------------------
  // Notify on content height + viewport changes.
  // -------------------------------------------------------------------------
  useLayoutEffect(() => {
    if (prevTotalRef.current !== totalHeight) {
      onContentHeightChange?.(totalHeight, prevTotalRef.current);
      prevTotalRef.current = totalHeight;
    }
  }, [totalHeight, onContentHeightChange]);

  useLayoutEffect(() => {
    onViewportHeightChange?.(effectiveViewport);
  }, [effectiveViewport, onViewportHeightChange]);

  // -------------------------------------------------------------------------
  // Visible range. Clamp the effective offset so a shrinking total height
  // never leaves us scrolled past the end.
  // -------------------------------------------------------------------------
  const maxOffset = Math.max(0, totalHeight - effectiveViewport);
  const effectiveOffset = Math.max(0, Math.min(maxOffset, scrollOffset));

  const { first, last } = useMemo(
    () => visibleRange(offsets, heights, effectiveOffset, effectiveViewport),
    [offsets, heights, effectiveOffset, effectiveViewport],
  );

  const firstRender = Math.max(0, first - overscan);
  const lastRender = Math.min(items.length - 1, last + overscan);

  const topSpacerHeight = offsets[firstRender] ?? 0;

  let bottomSpacerHeight = 0;
  const nextIdx = lastRender + 1;
  if (nextIdx < items.length) {
    const topOfRemaining = offsets[nextIdx] ?? 0;
    const lastTotal =
      (offsets[items.length - 1] ?? 0) + (heights[items.length - 1] ?? estimatedHeight);
    bottomSpacerHeight = lastTotal - topOfRemaining;
  }

  // -------------------------------------------------------------------------
  // Item measurement callback (stable identity).
  // -------------------------------------------------------------------------
  const measureItem = useCallback((key: string, width: number, height: number): void => {
    if (height <= 0) return;
    const cacheKey = heightCacheKey(key, width);
    const previous = itemHeightsRef.current.get(cacheKey);
    if (previous !== height) {
      itemHeightsRef.current.set(cacheKey, height);
      setVersion((v) => v + 1);
    }
  }, []);

  // -------------------------------------------------------------------------
  // Imperative ref API.
  // -------------------------------------------------------------------------
  const setOffset = useCallback(
    (next: number): void => {
      const max = Math.max(0, totalHeight - effectiveViewport);
      const clamped = Math.max(0, Math.min(max, next));
      if (clamped !== scrollOffsetRef.current) {
        scrollOffsetRef.current = clamped;
        onScroll?.(clamped);
      }
    },
    [totalHeight, effectiveViewport, onScroll],
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollBy: (delta) => {
        const base = Math.max(0, Math.min(maxOffset, scrollOffsetRef.current));
        setOffset(base + delta);
      },
      scrollTo: (offset) => setOffset(offset),
      scrollToTop: () => setOffset(0),
      scrollToBottom: () => setOffset(maxOffset),
      getScrollOffset: () => scrollOffsetRef.current,
      getContentHeight: () => totalHeight,
      getViewportHeight: () => effectiveViewport,
      getBottomOffset: () => maxOffset,
      remeasure: () => {
        // Box metrics update on their own; bump the version so offsets are
        // re-derived from the current cache.
        setVersion((v) => v + 1);
      },
    }),
    [totalHeight, effectiveViewport, maxOffset, setOffset],
  );

  // Keep the internal ref in sync with the controlled prop (clamped).
  scrollOffsetRef.current = effectiveOffset;

  // When the clamp changes the offset, notify the parent so its state agrees.
  useLayoutEffect(() => {
    if (effectiveOffset !== scrollOffset) onScroll?.(effectiveOffset);
  }, [effectiveOffset, scrollOffset, onScroll]);

  const measuredWidth = viewportWidth > 0 ? viewportWidth : 80;

  return (
    <Box
      ref={viewportNodeRef}
      flexGrow={1}
      flexShrink={1}
      minWidth={0}
      flexDirection="column"
      overflow={debug ? undefined : "hidden"}
    >
      {/* No clip here: Ink only honors the innermost overflow clip, so a
          clipped content box would shadow the viewport root's clip above. */}
      <Box width="100%" flexDirection="column" flexShrink={0} marginTop={-effectiveOffset}>
        {topSpacerHeight > 0 ? <Box width="100%" height={topSpacerHeight} flexShrink={0} /> : null}
        {items.slice(firstRender, lastRender + 1).map((item, sliceIdx) => {
          const index = firstRender + sliceIdx;
          const key = itemKey(item, index);
          return (
            <MeasuredItem key={key} itemKey={key} width={measuredWidth} onMeasure={measureItem}>
              {renderItem(item, index)}
            </MeasuredItem>
          );
        })}
        {bottomSpacerHeight > 0 ? (
          <Box width="100%" height={bottomSpacerHeight} flexShrink={0} />
        ) : null}
      </Box>
    </Box>
  );
}

/**
 * Type-erased public wrapper. The non-generic `WindowedListImpl` carries the
 * ref forwarding; this wrapper restores the generic at the call site.
 */
export const WindowedList = forwardRef(WindowedListImpl) as <T>(
  props: Omit<WindowedListProps, "items" | "itemKey" | "renderItem"> & {
    items: readonly T[];
    itemKey: (item: T, index: number) => string;
    renderItem: (item: T, index: number) => React.ReactNode;
    ref?: React.Ref<WindowedListRef>;
  },
) => React.ReactElement;
