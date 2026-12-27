/**
 * Microbenchmark for the TUI reducer pipeline.
 *
 * Runs synthetic load against the pure parts of the TUI (no React rendering)
 * and prints wall-clock timings. Invoke with `bun run bench/tui.bench.ts`.
 * For end-to-end keystroke latency in a real PTY, use
 * `bun run bench/tui-render.bench.ts [chat|perf]`.
 */

import {
  type LiveSlice,
  type TranscriptSlice,
  applyUiEvent,
  initialLiveSlice,
  initialTranscriptSlice,
} from "../src/cli/tui/state.ts";
import type { UiEvent } from "../src/cli/tui/types.ts";

const STREAM_ITEMS = 1000;
const ASSISTANT_LEN = 4096;

function bench(name: string, iter: () => void): number {
  // Warm up.
  for (let i = 0; i < 3; i++) iter();
  const start = performance.now();
  iter();
  const elapsed = performance.now() - start;
  console.log(`  ${name.padEnd(40)} ${elapsed.toFixed(3)} ms`);
  return elapsed;
}

function synthTranscript(n: number): TranscriptSlice {
  const items = [];
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) {
      items.push({ id: i + 1, kind: "user", text: `q ${i}` });
    } else {
      items.push({
        id: i + 1,
        kind: "assistant",
        text: `a ${i}`,
        model: "bench",
        time: "00:00",
      });
    }
  }
  return initialTranscriptSlice(n + 1, items);
}

function benchStreaming(): void {
  console.log("Streaming 1,000 deltas into a 1-turn transcript:");
  let t = synthTranscript(0);
  let l: LiveSlice = initialLiveSlice;

  bench("1,000 deltas (4 KB total payload)", () => {
    for (let i = 0; i < STREAM_ITEMS; i++) {
      const chunk = "x".repeat(ASSISTANT_LEN / STREAM_ITEMS);
      const e: UiEvent = { t: "assistant-delta", text: chunk };
      const out = applyUiEvent(t, l, e);
      t = out.transcript;
      l = out.live;
    }
  });
}

function benchTranscript(): void {
  console.log("Transcript reducer: 500 push events:");
  bench("500 assistant-end events on an empty transcript", () => {
    let t = synthTranscript(0);
    let l: LiveSlice = initialLiveSlice;
    for (let i = 0; i < 500; i++) {
      ({ live: l } = applyUiEvent(t, l, { t: "assistant-delta", text: "Hello " }));
      ({ transcript: t, live: l } = applyUiEvent(t, l, { t: "assistant-end", model: "m" }));
    }
  });
}

console.log("TUI microbenchmark (no rendering — pure reducer + math)\n");
benchStreaming();
benchTranscript();
console.log(
  "\nDone. For keystroke latency in a real PTY: `bun run bench/tui-render.bench.ts [chat|perf]`.",
);
