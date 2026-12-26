/**
 * Headless PTY driver for the M0 spike.
 *
 * Boots spikes/opentui/index.tsx in a Bun.Terminal, optionally sends input,
 * then checks the byte stream for the terminal modes the app must restore.
 *
 * Usage:
 *   bun run spikes/opentui/pty.ts boot
 *   bun run spikes/opentui/pty.ts quit        # Ctrl+Q path
 *   bun run spikes/opentui/pty.ts sigterm     # external SIGTERM path
 *   bun run spikes/opentui/pty.ts sigint      # external SIGINT path
 *   bun run spikes/opentui/pty.ts resize      # 120x36 -> 90x28
 *   bun run spikes/opentui/pty.ts keys        # type text, Enter, Ctrl+J
 *   bun run spikes/opentui/pty.ts mouse       # click a row and a modal option
 *   bun run spikes/opentui/pty.ts paste       # bracketed paste of 3 lines
 */
const mode = process.argv[2] ?? "boot";
const COLS = 120;
const ROWS = 36;
const decoder = new TextDecoder();

const chunks: Uint8Array[] = [];
let bytes = 0;
let firstDataAt = 0;
const spawnedAt = Date.now();

let exitInfo = "still running";
const terminal = new Bun.Terminal({
  cols: COLS,
  rows: ROWS,
  name: "xterm-256color",
  data(_t, data) {
    if (!firstDataAt) firstDataAt = Date.now();
    chunks.push(data.slice());
    bytes += data.length;
  },
});

const proc = Bun.spawn(["bun", "run", "spikes/opentui/index.tsx"], {
  cwd: import.meta.dir + "/../..",
  terminal,
  env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
});

proc.exited.then((code) => {
  exitInfo = `exit=${code} signal=${proc.signalCode ?? "none"}`;
});

const sleep = (ms: number) => Bun.sleep(ms);
const rawBytes = () => Buffer.concat(chunks);
const allText = () => decoder.decode(rawBytes());
const has = (seq: string) => allText().includes(seq);

async function waitForBoot() {
  for (let i = 0; i < 60; i++) {
    if (bytes > 0 && has("\x1b[?1049h")) return true;
    await sleep(100);
  }
  return false;
}

async function waitExit(ms = 2500) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (proc.exitCode !== null) return true;
    await sleep(50);
  }
  return false;
}

const booted = await waitForBoot();
console.log(
  `boot: alt-screen=${has("\x1b[?1049h")} bytes=${bytes} booted=${booted} first-bytes=${firstDataAt - spawnedAt}ms`,
);

if (mode === "dump") {
  await sleep(800);
  const raw = rawBytes();
  await Bun.write("/tmp/opentui-stream.bin", raw);
  console.log(`dump: ${raw.length} bytes -> /tmp/opentui-stream.bin`);
  terminal.write("\x11");
  await waitExit();
}

if (mode === "quit") {
  await sleep(700);
  terminal.write("\x11"); // Ctrl+Q
  await waitExit();
}

if (mode === "sigterm") {
  await sleep(700);
  proc.kill("SIGTERM");
  await waitExit();
}

if (mode === "sigint") {
  await sleep(700);
  proc.kill("SIGINT");
  await waitExit();
}

if (mode === "ctrl-c-twice") {
  await sleep(700);
  terminal.write("\x03");
  await sleep(250);
  terminal.write("\x03");
  await waitExit();
}

if (mode === "resize") {
  await sleep(700);
  terminal.resize(90, 28);
  await sleep(700);
  console.log(`resize: sent 90x28, bytes=${bytes}`);
  terminal.write("\x11");
  await waitExit();
}

if (mode === "keys") {
  await sleep(700);
  terminal.write("привет");
  await sleep(150);
  terminal.write("\x0a"); // Ctrl+J -> newline
  terminal.write("строка два");
  await sleep(150);
  terminal.write("\r"); // Enter -> submit
  await sleep(700);
  console.log(`keys: bytes=${bytes}`);
  terminal.write("\x11");
  await waitExit();
}

if (mode === "mouse") {
  await sleep(700);
  // SGR mouse: press+release row 5 col 10 (1-based), then open modal + click option 2.
  terminal.write("\x1b[<0;10;5M\x1b[<0;10;5m");
  await sleep(200);
  terminal.write("\x14"); // Ctrl+T toggles the modal
  await sleep(200);
  terminal.write("\x1b[<0;30;17M\x1b[<0;30;17m");
  await sleep(700);
  console.log(`mouse: bytes=${bytes}`);
  terminal.write("\x11");
  await waitExit();
}

if (mode === "paste") {
  await sleep(700);
  terminal.write("\x1b[200~" + Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n") + "\x1b[201~");
  await sleep(700);
  console.log(`paste: bytes=${bytes}`);
  terminal.write("\x11");
  await waitExit();
}

if (mode === "boot") {
  await sleep(700);
  terminal.write("\x11");
  await waitExit();
}

// Leave-alt-screen / mouse-off sequences that must appear when the app exits.
const leaveAlt = has("\x1b[?1049l");
const mouseOff = ["\x1b[?1000l", "\x1b[?1002l", "\x1b[?1003l", "\x1b[?1006l", "\x1b[?1015l"].filter(
  (seq) => has(seq),
);
const rawModeNotice = has("stty");
console.log(
  `exit: ${exitInfo} | leave-alt-screen=${leaveAlt} | mouse-off=${mouseOff.join(",") || "none"} | raw-notice=${rawModeNotice}`,
);

if (proc.exitCode === null) {
  proc.kill("SIGKILL");
}
terminal.close();
await Bun.write("/tmp/opentui-stream.bin", rawBytes());
const all = allText();
const lastSync = all.lastIndexOf("\x1b[?2026h");
const lastFrame = lastSync >= 0 ? all.slice(lastSync) : all;
const find = (needle: string) => (lastFrame.includes(needle) ? "yes" : "no");
console.log(
  `checks: submitted=${find("submitted")} modal=${find("Allow exec?")} paste=${find("86c/12l")} resize=${find("90×28")} rowClicked=${find("click row")}`,
);
process.exit(0);
