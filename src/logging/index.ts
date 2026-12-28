import { GetResponsibleModule } from "@antelopejs/interface-core";
import type { AntelopeLogging } from "@antelopejs/interface-core/config";
import eventLog, {
  type Log,
} from "@antelopejs/interface-core/logging/listener";

import type { OutputChannel, OutputStream } from "../core/output";
import {
  formatLogMessageWithRightAlignedDate,
  getProcessTasks,
  processStreams,
  redactSecrets,
} from "../core/output";
import { mergeDeep, isString } from "../utils";
import { renderLogTemplate } from "./log-template";

const DEFAULT_DATE_FORMAT = "yyyy-MM-dd HH:mm:ss";
const CORE_MODULE_NAME = "core";
const DEFAULT_FORMATTER_KEY = "default";
const DEFAULT_LEVEL_NAME = "LOG";
/** The channels on which core logs the commands and remotes it handles. */
const COMMAND_CHANNEL = /^(?:loader|cli)(?:\.|$)/;
const LOG_SUFFIX = "{{chalk.reset}}{{chalk.dim}} {{chalk.reset}} {{ARGS}}";

export const levelNames = new Map([
  [0, "TRACE"],
  [10, "DEBUG"],
  [20, "INFO"],
  [30, "WARN"],
  [40, "ERROR"],
]);

export const levelMap = {
  trace: 0,
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
} as const;

/** Whether a name is one of the `levelMap` level names, own keys only. */
export function isLevelName(name: string): name is keyof typeof levelMap {
  return Object.hasOwn(levelMap, name);
}

export const defaultConfigLogging: AntelopeLogging = {
  enabled: true,
  moduleTracking: { enabled: false, includes: [], excludes: [] },
  formatter: {
    "0": `{{chalk.gray}}[{{DATE}}] {{chalk.magenta}}{{chalk.bold}}[TRACE]${LOG_SUFFIX}`,
    "10": `{{chalk.gray}}[{{DATE}}] {{chalk.blue}}{{chalk.bold}}[DEBUG]${LOG_SUFFIX}`,
    "20": `{{chalk.gray}}[{{DATE}}] {{chalk.green}}{{chalk.bold}}[INFO]${LOG_SUFFIX}`,
    "30": `{{chalk.gray}}[{{DATE}}] {{chalk.yellow}}{{chalk.bold}}[WARN]${LOG_SUFFIX}`,
    "40": `{{chalk.gray}}[{{DATE}}] {{chalk.red}}{{chalk.bold}}[ERROR]${LOG_SUFFIX}`,
    default: `{{chalk.gray}}[{{DATE}}] {{chalk.white}}{{chalk.bold}}[LOG]${LOG_SUFFIX}`,
  },
  dateFormat: DEFAULT_DATE_FORMAT,
};

/**
 * Who the log lines of the process are written for. `app`: the process runs
 * an application and its log lines are its output, on stdout, with errors on
 * stderr. `cli`: the process runs a CLI command whose stdout only carries its
 * result, so every log line is feedback, on stderr.
 */
export type LogAudience = "app" | "cli";

interface LogRoute {
  standard: OutputChannel;
  error: OutputChannel;
}

const LOG_ROUTES: Record<LogAudience, LogRoute> = {
  app: { standard: "result", error: "feedback" },
  cli: { standard: "feedback", error: "feedback" },
};

let eventLogUnregister: (() => void) | null = null;
let loggingConfig: AntelopeLogging = defaultConfigLogging;
let logAudience: LogAudience = "app";

const channelCache = new Map<string, number>();
const channelFilters: Record<string, number | string> = {};

function resolveLevelValue(level: number | string): number {
  if (isString(level)) {
    const normalized = level.toLowerCase();
    if (isLevelName(normalized)) {
      return levelMap[normalized];
    }
    const numeric = Number(level);
    if (level.trim() !== "" && !Number.isNaN(numeric)) {
      return numeric;
    }
    return levelMap.warn;
  }
  return level;
}

function getChannelFilter(channel: string): number {
  if (!loggingConfig.channelFilter) {
    return levelMap.info;
  }

  let match = -1;
  let matchValue: number | string = levelMap.info;
  for (const key of Object.keys(loggingConfig.channelFilter)) {
    if (key.endsWith("*")) {
      const prefix = key.substring(0, key.length - 1);
      if (channel.startsWith(prefix) && match < key.length - 1) {
        match = key.length - 1;
        matchValue = loggingConfig.channelFilter[key];
      }
    } else if (channel === key) {
      matchValue = loggingConfig.channelFilter[key];
      break;
    }
  }

  return resolveLevelValue(matchValue);
}

function shouldIgnoreChannel(log: Log): boolean {
  let filter = channelCache.get(log.channel);
  if (filter === undefined) {
    filter = getChannelFilter(log.channel);
    channelCache.set(log.channel, filter);
  }
  return filter > log.levelId;
}

function shouldIgnoreModule(module: string): boolean {
  const excludes = loggingConfig.moduleTracking?.excludes ?? [];
  const includes = loggingConfig.moduleTracking?.includes ?? [];

  if (excludes.includes(module)) {
    return true;
  }

  return includes.length > 0 && !includes.includes(module);
}

function clearChannelCache(): void {
  channelCache.clear();
}

function configureFilters(): void {
  const channelFiltersEntries = Object.entries(channelFilters);
  if (channelFiltersEntries.length === 0) {
    return;
  }
  if (!loggingConfig.channelFilter) {
    loggingConfig.channelFilter = {};
  }
  for (const [channel, level] of channelFiltersEntries) {
    loggingConfig.channelFilter[channel] = level;
  }
}

function formatterKey(
  formatter: Record<string, string>,
  levelId: number,
): string {
  const levelKey = String(levelId);
  return Object.hasOwn(formatter, levelKey) ? levelKey : DEFAULT_FORMATTER_KEY;
}

/**
 * The saved template a log line of this level is rendered with, `undefined`
 * when the level keeps the built-in format.
 *
 * A level uses its own template, or the `default` one when it has none. A
 * template equal to the built-in one is not a customization: older versions
 * of `ajs project logging set` copied the whole built-in block into the
 * project configuration, and those projects keep the built-in format.
 */
function findSavedTemplate(levelId: number): string | undefined {
  const formatter = loggingConfig.formatter ?? {};
  const key = formatterKey(formatter, levelId);
  const template = formatter[key];
  if (!template || template === defaultConfigLogging.formatter?.[key]) {
    return undefined;
  }
  return template;
}

function formatLogLine(
  log: Log,
  stream: OutputStream,
  module?: string,
): string {
  const template = findSavedTemplate(log.levelId);
  if (template === undefined) {
    return formatLogMessageWithRightAlignedDate(
      loggingConfig,
      log,
      module,
      stream,
    );
  }
  return renderLogTemplate(template, {
    log,
    module,
    levelName: levelNames.get(log.levelId) ?? DEFAULT_LEVEL_NAME,
    dateFormat: loggingConfig.dateFormat || DEFAULT_DATE_FORMAT,
    stream,
  });
}

function logChannel(levelId: number): OutputChannel {
  const route = LOG_ROUTES[logAudience];
  return levelId >= levelMap.error ? route.error : route.standard;
}

/**
 * Writes one log line. Only core's own command lines are redacted: a module
 * may print a token on purpose, as the DMS does with its setup address.
 */
function writeLogLine(log: Log, module?: string): void {
  const stream = processStreams()[logChannel(log.levelId)];
  const line = formatLogLine(log, stream, module);
  const message = COMMAND_CHANNEL.test(log.channel)
    ? redactSecrets(line)
    : line;
  getProcessTasks().write(stream, `${message}\n`);
}

/**
 * The module a log line is attributed to, `undefined` when tracking is off.
 *
 * Asking for the responsible module can itself log: `GetResponsibleModule`
 * reports an async-context warning through this very logger whenever the call
 * comes from a timer callback, and handling that warning would ask for the
 * responsible module again, and again, until the process runs out of memory.
 *
 * A nested line is still emitted, and still filtered like any other — it
 * simply does not go looking for an owner a second time. It belongs to the
 * core module: it is the framework reporting on itself, never a module's own
 * message. Nothing awaits between the flag being raised and lowered, so a
 * single flag is enough to tell a nested call from a fresh one.
 */
let attributingModule = false;

function resolveResponsibleModule(): string | undefined {
  if (!loggingConfig.moduleTracking?.enabled) {
    return undefined;
  }
  if (attributingModule) {
    return CORE_MODULE_NAME;
  }

  attributingModule = true;
  try {
    return GetResponsibleModule() || CORE_MODULE_NAME;
  } finally {
    attributingModule = false;
  }
}

function registerLogHandler(): void {
  const handler = (log: Log) => {
    if (shouldIgnoreChannel(log)) {
      return;
    }
    const module = resolveResponsibleModule();
    if (module !== undefined && shouldIgnoreModule(module)) {
      return;
    }
    writeLogLine(log, module);
  };
  eventLog.register(handler);
  eventLogUnregister = () => eventLog.unregister(handler);
}

export function setupAntelopeProjectLogging(config?: AntelopeLogging): void {
  loggingConfig = mergeDeep({}, defaultConfigLogging, config);
  loggingConfig.channelFilter &&= { ...loggingConfig.channelFilter };
  clearChannelCache();

  if (eventLogUnregister) {
    eventLogUnregister();
    eventLogUnregister = null;
  }

  if (!loggingConfig.enabled) {
    return;
  }

  configureFilters();
  registerLogHandler();
}

/**
 * Sets who the log lines are written for, see {@link LogAudience}. Set once
 * by whoever owns the process: the CLI entry point for its commands, the
 * runtime when it launches an application. Defaults to `app`.
 */
export function setLogAudience(audience: LogAudience): void {
  logAudience = audience;
}

export function addChannelFilter(channel: string, level: number): void {
  channelFilters[channel] = level;
  clearChannelCache();

  if (!loggingConfig.channelFilter) {
    loggingConfig.channelFilter = {};
  }
  loggingConfig.channelFilter[channel] = level;
}
