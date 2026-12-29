import type { AntelopeLogging } from "@antelopejs/interface-core/config";
import { inspect } from "node:util";
import { createColors } from "picocolors";

import { hasProcessColorSupport } from "./capabilities";
import type { OutputStream } from "./types";
import {
  isBoolean,
  isFunction,
  isNumber,
  isString,
  isSymbol,
} from "../../utils";

const LOG_LEVELS = {
  ERROR: 40,
  WARN: 30,
  INFO: 20,
  DEBUG: 10,
  TRACE: 0,
  NO_PREFIX: -1,
} as const;

const DEFAULT_TERMINAL_WIDTH = 80;
const DEFAULT_DATE_FORMAT = "yyyy-MM-dd HH:mm:ss";
const INNER_ERROR_MARKER = "  - ";
const INNER_ERROR_INDENT = "    ";
const CIRCULAR_ERROR = "[Circular]";
const CAUSE_MARKER = "  Caused by: ";
const INSPECTED_DEPTH = 5;

type LogColor = "red" | "yellow" | "green" | "blue" | "magenta" | "white";

interface LevelInfo {
  name: string;
  color: LogColor;
}

const LEVEL_INFO = new Map<number, LevelInfo>([
  [LOG_LEVELS.ERROR, { name: "ERROR", color: "red" }],
  [LOG_LEVELS.WARN, { name: "WARN", color: "yellow" }],
  [LOG_LEVELS.INFO, { name: "INFO", color: "green" }],
  [LOG_LEVELS.DEBUG, { name: "DEBUG", color: "blue" }],
  [LOG_LEVELS.TRACE, { name: "TRACE", color: "magenta" }],
  [LOG_LEVELS.NO_PREFIX, { name: "", color: "white" }],
]);

const DEFAULT_LEVEL_INFO = { name: "LOG", color: "white" } as const;

export function isTerminalOutput(): boolean {
  return process.stdout.isTTY && process.stderr.isTTY;
}

const ESCAPE = "\u001b";
const SGR_PARAMETERS = "0123456789;";

/**
 * The index just past the SGR sequence that starts at `start`: `ESC [`, then
 * digits and semicolons, then `m`. `undefined` when none starts there.
 */
function sgrSequenceEnd(str: string, start: number): number | undefined {
  if (str[start + 1] !== "[") return undefined;
  let index = start + 2;
  while (index < str.length && SGR_PARAMETERS.includes(str[index])) index++;
  return str[index] === "m" ? index + 1 : undefined;
}

export function stripAnsiCodes(str: string): string {
  let stripped = "";
  let kept = 0;
  let escape = str.indexOf(ESCAPE);
  while (escape !== -1) {
    const end = sgrSequenceEnd(str, escape);
    if (end !== undefined) {
      stripped += str.slice(kept, escape);
      kept = end;
    }
    escape = str.indexOf(ESCAPE, end ?? escape + 1);
  }
  return stripped + str.slice(kept);
}

const ESC = "\\u001B";
const BEL = "\\u0007";

function colorEscapeSequenceRegex(): RegExp {
  return new RegExp(`${ESC}\\[[0-9;]*m`, "g");
}

function terminalTitleSequenceRegex(): RegExp {
  return new RegExp(`${ESC}\\].*?${BEL}`, "g");
}

function miscTerminalSequenceRegex(): RegExp {
  return new RegExp(`${ESC}\\].*?(?=${ESC}\\[|$)`, "g");
}

export function stripAnsi(str: string): string {
  return str
    .replace(colorEscapeSequenceRegex(), "")
    .replace(terminalTitleSequenceRegex(), "")
    .replace(miscTerminalSequenceRegex(), "");
}

function indentWithMarker(text: string, marker: string): string {
  return text
    .split("\n")
    .map((line, index) => `${index === 0 ? marker : INNER_ERROR_INDENT}${line}`)
    .join("\n");
}

function aggregatedErrors(error: Error, ancestors: Set<Error>): string[] {
  if (!(error instanceof AggregateError) || !Array.isArray(error.errors)) {
    return [];
  }
  return error.errors.map((inner: LogValue) =>
    indentWithMarker(serializeLogValue(inner, ancestors), INNER_ERROR_MARKER),
  );
}

function causeOf(error: Error, ancestors: Set<Error>): string[] {
  if (error.cause === undefined) return [];
  return [
    indentWithMarker(serializeLogValue(error.cause, ancestors), CAUSE_MARKER),
  ];
}

/**
 * An error's stack, followed by every error it aggregates and by its cause,
 * one level deeper each.
 *
 * Neither shows in a stack, and they are what explains the failure: a failed
 * module reload, shutdown or construction reports its errors as an
 * `AggregateError`, and Node's `fetch failed` keeps the actual reason (a
 * refused connection, a DNS or TLS failure) in its `cause`.
 */
function serializeError(error: Error, ancestors: Set<Error>): string {
  const summary = error.stack ?? error.message;
  ancestors.add(error);
  const details = [
    ...aggregatedErrors(error, ancestors),
    ...causeOf(error, ancestors),
  ];
  ancestors.delete(error);
  return [summary, ...details].join("\n");
}

/** Whether JSON leaves out what `value` holds, as it does for an error's message. */
function isLostInJson(value: LogValue): boolean {
  return value instanceof Error || value instanceof Map || value instanceof Set;
}

/** One argument of a log call: a value of any type, as `console.log` takes it. */
type LogValue = {} | null | undefined;

/**
 * @param ancestors - The errors being serialized around this value, so an error that contains itself prints as `[Circular]`
 */
export function serializeLogValue(
  value: LogValue,
  ancestors = new Set<Error>(),
): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (isString(value)) return value;
  if (isNumber(value) || isBoolean(value)) return String(value);
  if (value instanceof Error) {
    return ancestors.has(value)
      ? CIRCULAR_ERROR
      : serializeError(value, ancestors);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  }
  if (isSymbol(value) || isFunction(value)) return inspect(value);

  try {
    let isComplete = true;
    const json = JSON.stringify(
      value,
      (_key, nested: LogValue) => {
        isComplete &&= !isLostInJson(nested);
        return nested;
      },
      2,
    );
    return isComplete ? json : inspect(value, { depth: INSPECTED_DEPTH });
  } catch {
    return inspect(value);
  }
}

/** Supports common format patterns like `yyyy-MM-dd HH:mm:ss`. */
export function formatDate(date: Date, format: string): string {
  const padZero = (num: number, length = 2) =>
    String(num).padStart(length, "0");

  const replacements = {
    yyyy: String(date.getFullYear()),
    MM: padZero(date.getMonth() + 1),
    dd: padZero(date.getDate()),
    HH: padZero(date.getHours()),
    mm: padZero(date.getMinutes()),
    ss: padZero(date.getSeconds()),
    SSS: padZero(date.getMilliseconds(), 3),
    yy: String(date.getFullYear()).slice(-2),
    M: String(date.getMonth() + 1),
    d: String(date.getDate()),
    H: String(date.getHours()),
    m: String(date.getMinutes()),
    s: String(date.getSeconds()),
  };

  let result = format;
  for (const [pattern, value] of Object.entries(replacements)) {
    result = result.replace(pattern, value);
  }

  return result;
}

export function formatLogMessageWithRightAlignedDate(
  logging: AntelopeLogging,
  log: { levelId: number; args: unknown[]; time: number },
  module?: string,
  stream: OutputStream = process.stdout,
): string {
  const colors = createColors(hasProcessColorSupport(stream));
  const message = log.args.map((arg) => serializeLogValue(arg)).join(" ");

  let messageWithLevel: string;
  if (log.levelId === LOG_LEVELS.NO_PREFIX) {
    messageWithLevel = message;
  } else {
    const levelInfo = LEVEL_INFO.get(log.levelId) ?? DEFAULT_LEVEL_INFO;
    messageWithLevel = `${colors[levelInfo.color](`[${levelInfo.name}]`)} ${message}`;
  }

  if (logging.moduleTracking?.enabled && module) {
    messageWithLevel = `(${module}) ${messageWithLevel}`;
  }

  const dateStr = formatDate(
    new Date(log.time),
    logging.dateFormat || DEFAULT_DATE_FORMAT,
  );
  const dateText = colors.gray(`[${dateStr}]`);

  if (!isTerminalOutput()) {
    return `${dateText} ${messageWithLevel}`;
  }

  const terminalWidth = process.stdout.columns || DEFAULT_TERMINAL_WIDTH;
  const dateWidth = stripAnsi(dateText).length;
  const minGap = 2;
  const lastLine = messageWithLevel.slice(
    messageWithLevel.lastIndexOf("\n") + 1,
  );
  const padding = Math.max(
    1,
    terminalWidth - dateWidth - stripAnsi(lastLine).length - minGap,
  );
  return `${messageWithLevel}${" ".repeat(padding)}${dateText}`;
}
