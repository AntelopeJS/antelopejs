import { isEnabledFlag, isSet } from "./flags";
import type {
  CapabilityContext,
  ChannelFlags,
  InteractivityContext,
  OutputCapabilities,
  OutputStream,
  OutputStreams,
} from "./types";
import { isQuietRun, isVerboseRun } from "./verbosity";

interface EnvironmentMatch {
  variable: string;
  values?: string[];
}

export const NO_COLOR_FLAG = "--no-color";
const DUMB_TERMINAL = "dumb";
const LINUX_CONSOLE_TERMINAL = "linux";
const WINDOWS_PLATFORM = "win32";
const LOCALE_VARIABLES = ["LC_ALL", "LC_CTYPE", "LANG"];
const UTF8_LOCALE_PATTERN = /utf-?8/i;

const UNICODE_WINDOWS_TERMINALS: EnvironmentMatch[] = [
  { variable: "WT_SESSION" },
  { variable: "TERMINUS_SUBLIME" },
  { variable: "ConEmuTask", values: ["{cmd::Cmder}"] },
  { variable: "TERM_PROGRAM", values: ["Terminus-Sublime", "vscode"] },
  {
    variable: "TERM",
    values: [
      "xterm-256color",
      "alacritty",
      "rxvt-unicode",
      "rxvt-unicode-256color",
    ],
  },
  { variable: "TERMINAL_EMULATOR", values: ["JetBrains-JediTerm"] },
];

function matchesEnvironment(
  env: NodeJS.ProcessEnv,
  match: EnvironmentMatch,
): boolean {
  const value = Object.hasOwn(env, match.variable)
    ? env[match.variable]
    : undefined;
  if (!isSet(value)) {
    return false;
  }
  return match.values?.includes(value) ?? true;
}

function hasUtf8Locale(env: NodeJS.ProcessEnv): boolean {
  const locale = LOCALE_VARIABLES.map((name) => env[name]).find(isSet);
  return locale === undefined || UTF8_LOCALE_PATTERN.test(locale);
}

/**
 * Whether the terminal can draw the Unicode symbol set. Never on a dumb
 * terminal; on Windows only in terminals known to render it (the legacy
 * console does not); elsewhere unless the locale is explicitly not UTF-8 or
 * the output is the Linux virtual console.
 */
export function hasUnicodeSupport(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  if (env.TERM === DUMB_TERMINAL) {
    return false;
  }
  if (platform === WINDOWS_PLATFORM) {
    return UNICODE_WINDOWS_TERMINALS.some((match) =>
      matchesEnvironment(env, match),
    );
  }
  return env.TERM !== LINUX_CONSOLE_TERMINAL && hasUtf8Locale(env);
}

function isColorDisabled(context: CapabilityContext): boolean {
  return context.argv.includes(NO_COLOR_FLAG) || isSet(context.env.NO_COLOR);
}

/**
 * Whether a stream gets colors. `--no-color` and `NO_COLOR` always win, then
 * `FORCE_COLOR` (`0` or `false` turns colors off), then colors are only
 * used on an interactive terminal that is neither dumb nor running in CI.
 */
export function hasColorSupport(
  context: CapabilityContext,
  stream: OutputStream,
): boolean {
  if (isColorDisabled(context)) {
    return false;
  }
  const { env } = context;
  if (isSet(env.FORCE_COLOR)) {
    return isEnabledFlag(env.FORCE_COLOR);
  }
  if (env.TERM === DUMB_TERMINAL || isEnabledFlag(env.CI)) {
    return false;
  }
  return stream.isTTY === true;
}

function mapChannels(
  streams: OutputStreams,
  detect: (stream: OutputStream) => boolean,
): ChannelFlags {
  return { result: detect(streams.result), feedback: detect(streams.feedback) };
}

export function detectCapabilities(
  context: CapabilityContext,
): OutputCapabilities {
  return {
    hasUnicode: hasUnicodeSupport(context.env, context.platform),
    colors: mapChannels(context.streams, (stream) =>
      hasColorSupport(context, stream),
    ),
    terminals: mapChannels(context.streams, (stream) => stream.isTTY === true),
  };
}

/**
 * Whether progress can be drawn as an animated task list: feedback goes to
 * an interactive terminal that is not dumb, the run is not in CI, and it is
 * neither verbose (verbose runs print every log line instead) nor quiet.
 * Otherwise tasks only print their final line, append-only.
 */
export function hasLiveProgress(context: CapabilityContext): boolean {
  const { env } = context;
  const verbosity = { argv: context.argv, env };
  return (
    context.streams.feedback.isTTY === true &&
    env.TERM !== DUMB_TERMINAL &&
    !isEnabledFlag(env.CI) &&
    !isVerboseRun(verbosity) &&
    !isQuietRun(verbosity)
  );
}

/**
 * Whether questions can be asked: standard input and the stream prompts are
 * drawn on are terminals, and the run is not in CI.
 */
export function isInteractiveSession(context: InteractivityContext): boolean {
  return (
    context.input.isTTY === true &&
    context.output.isTTY === true &&
    !isEnabledFlag(context.env.CI)
  );
}

export function processStreams(): OutputStreams {
  return { result: process.stdout, feedback: process.stderr };
}

export function processCapabilityContext(): CapabilityContext {
  return {
    env: process.env,
    argv: process.argv,
    platform: process.platform,
    streams: processStreams(),
  };
}

/**
 * Whether a process stream gets colors, with the same rules as the CLI
 * output: `--no-color`, `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb`, CI and TTY.
 */
export function hasProcessColorSupport(stream: OutputStream): boolean {
  return hasColorSupport(processCapabilityContext(), stream);
}
