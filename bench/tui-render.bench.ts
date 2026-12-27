/**
 * Keystroke-to-redraw latency probe for the TUI.
 *
 * Boots the scripted fixture in a PTY (Bun.Terminal), measures the time from
 * process spawn to the first frame, then types a few characters and measures
 * how long each one takes to show up in the output stream.
 *
 * Usage: bun run bench/tui-render.bench.ts [chat|perf]
 * (perf = a 2000-message session; the target is under 50 ms per key.)
 */
const mode = process.argv[2] ?? "perf";
const COLS = 120;
const ROWS = 36;

interface Chunk {
  at: number;
  bytes: Uint8Array;
}

const chunks: Chunk[] = [];
const spawnedAt = performance.now();

const terminal = new Bun.Terminal({
  cols: COLS,
  rows: ROWS,
  name: "xterm-256color",
  data(_t, data) {
    chunks.push({ at: performance.now(), bytes: data.slice() });
  },
});

const proc = Bun.spawn(["bun", "run", "src/cli/tui/fixture.tsx"], {
  cwd: `${import.meta.dir}/..`,
  terminal,
  env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", FIXTURE_MODE: mode },
});

const sleep = (ms: number) => Bun.sleep(ms);

async function waitForFirstFrame(): Promise<number> {
  for (let i = 0; i < 100; i++) {
    const first = chunks[0];
    if (first) return first.at - spawnedAt;
    await sleep(50);
  }
  return Number.NaN;
}

const bootMs = await waitForFirstFrame();
// Let the first render settle.
await sleep(2500);

const latencies: number[] = [];
for (let i = 0; i < 10; i++) {
  const before = chunks.length;
  const started = performance.now();
  terminal.write("a");
  let latency = Number.NaN;
  for (let spin = 0; spin < 400; spin++) {
    const next = chunks[before];
    if (next) {
      latency = next.at - started;
      break;
    }
    await sleep(1);
  }
  latencies.push(latency);
  await sleep(120);
}

const sorted = [...latencies].filter(Number.isFinite).sort((a, b) => a - b);
const pick = (q: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN;

console.log(`mode: ${mode}`);
console.log(`boot → first frame: ${bootMs.toFixed(0)} ms`);
console.log(
  `keypress → redraw:  median ${pick(0.5).toFixed(1)} ms · p95 ${pick(0.95).toFixed(1)} ms · max ${Math.max(...sorted).toFixed(1)} ms (n=${sorted.length})`,
);

// Quit cleanly (Ctrl+C twice), then release the PTY.
terminal.write("\x03");
await sleep(150);
terminal.write("\x03");
const exitStart = performance.now();
while (proc.exitCode === null && performance.now() - exitStart < 2000) await sleep(20);
if (proc.exitCode === null) proc.kill("SIGKILL");
terminal.close();
process.exit(0);
