import pino, { type Logger, type LoggerOptions } from "pino";

/**
 * Lazy logger facade.
 *
 * `logger` is imported transitively by most of the codebase (session manager,
 * agent runner, …), so a pino instance created eagerly at module-evaluation
 * time would lock in `LOG_LEVEL` / TUI state before `cmdAgent` has parsed its
 * flags. Instead the underlying pino logger is created on first use and can be
 * re-leveled at runtime via {@link setLogLevel}.
 *
 * The pretty transport writes to stderr (fd 2), never stdout — while the
 * fullscreen TUI owns stdout, any stray log line would corrupt its frame
 * accounting.
 */

let instance: Logger | null = null;
let levelOverride: string | null = null;

function currentLevel(): string {
  return levelOverride ?? process.env["LOG_LEVEL"] ?? "info";
}

function createLogger(): Logger {
  const opts: LoggerOptions = {
    name: "tarantul",
    level: currentLevel(),
  };

  if (process.env["NODE_ENV"] !== "production") {
    opts.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "HH:MM:ss",
        ignore: "pid,hostname",
        destination: 2,
      },
    };
  }

  return pino(opts);
}

function getLogger(): Logger {
  if (!instance) instance = createLogger();
  return instance;
}

export const logger: Logger = new Proxy({} as Logger, {
  get(_target, property, receiver) {
    const active = getLogger();
    const value = Reflect.get(active, property, receiver) as unknown;
    if (typeof value === "function") {
      return (...args: unknown[]): unknown =>
        (value as (...a: unknown[]) => unknown).apply(active, args);
    }
    return value;
  },
  set(_target, property, value) {
    Reflect.set(getLogger(), property, value);
    return true;
  },
});

/** Change the active log level (also applies if the logger has not been created yet). */
export function setLogLevel(level: string): void {
  levelOverride = level;
  if (instance) instance.level = level;
}

/** Read the level that a newly-created logger would use right now. */
export function getLogLevel(): string {
  return currentLevel();
}
