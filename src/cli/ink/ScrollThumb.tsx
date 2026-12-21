import { Box, Text } from "ink";
import { memo } from "react";
import type React from "react";
import { thumbGeometry } from "./scroll-thumb.js";
import { layout } from "./theme.js";

/**
 * Rendered scrollbar thumb for the windowed viewport.
 *
 * Always occupies exactly one column (even when the content fits) so the
 * transcript width never toggles by a column — toggling would re-wrap every
 * message and force a full re-measure on every scrollability change.
 *
 * Drawn as a single column of full-block glyphs; the active thumb rows are
 * tinted with `layout.scrollbar.thumb`, the rest with `layout.scrollbar.track`.
 */
export interface ScrollThumbProps {
  contentHeight: number;
  viewportHeight: number;
  scrollOffset: number;
  /** How many rows to draw in the column. Defaults to the viewport height. */
  trackHeight?: number;
}

export const ScrollThumb = memo(function ScrollThumb({
  contentHeight,
  viewportHeight,
  scrollOffset,
  trackHeight,
}: ScrollThumbProps): React.ReactElement {
  const track = Math.max(1, trackHeight ?? Math.max(1, viewportHeight));
  const geom = thumbGeometry({
    track,
    viewport: viewportHeight,
    content: contentHeight,
    scroll: scrollOffset,
  });

  const rows: React.ReactElement[] = [];
  for (let i = 0; i < track; i++) {
    const inThumb = geom !== null && i >= geom.thumbTop && i < geom.thumbTop + geom.thumbHeight;
    rows.push(
      <Text key={`thumb-${i}`} color={inThumb ? layout.scrollbar.thumb : layout.scrollbar.track}>
        {geom === null ? " " : inThumb ? "█" : "▁"}
      </Text>,
    );
  }

  return (
    <Box flexDirection="column" width={1} flexShrink={0} height={track}>
      {rows}
    </Box>
  );
});
