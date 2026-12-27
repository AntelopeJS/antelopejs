import {
  CliError,
  getProcessPalette,
  NeedsInputError,
  type Prompter,
  USAGE_EXIT_CODE,
} from "../../../../core/output";
import type { SetOptions } from "./set-operations";

type SettingOption = keyof Omit<SetOptions, "project" | "env" | "interactive">;

interface OptionPairing {
  given: SettingOption;
  missing: SettingOption;
  reason: string;
}

const LEVEL_FORMAT_EXAMPLE =
  "ajs project logging set --level debug --format '[{{DATE}}] {{ARGS}}'";

const OPTION_PAIRINGS: OptionPairing[] = [
  {
    given: "level",
    missing: "format",
    reason:
      "--level selects which level template --format replaces; it does not set a minimum log level.",
  },
  {
    given: "format",
    missing: "level",
    reason: "--format replaces the template of the level --level selects.",
  },
];

const OPPOSITE_OPTIONS: [SettingOption, SettingOption][] = [
  ["enable", "disable"],
  ["enableModuleTracking", "disableModuleTracking"],
];

const NON_EMPTY_OPTIONS: SettingOption[] = [
  "includeModule",
  "excludeModule",
  "removeInclude",
  "removeExclude",
  "dateFormat",
];

export const SET_COMMAND = "ajs project logging set";

export const SET_OPTION_FLAGS: Record<SettingOption, string> = {
  enable: "--enable",
  disable: "--disable",
  enableModuleTracking: "--enable-module-tracking",
  disableModuleTracking: "--disable-module-tracking",
  includeModule: "--include-module",
  excludeModule: "--exclude-module",
  removeInclude: "--remove-include",
  removeExclude: "--remove-exclude",
  level: "--level",
  format: "--format",
  dateFormat: "--date-format",
};

function isSettingOption(key: string): key is SettingOption {
  return Object.hasOwn(SET_OPTION_FLAGS, key);
}

const SETTING_OPTIONS = Object.keys(SET_OPTION_FLAGS).filter(isSettingOption);

function hasSetting(options: SetOptions): boolean {
  return SETTING_OPTIONS.some((option) => options[option] !== undefined);
}

/**
 * Whether the command asks its questions: on `--interactive`, or when no
 * setting is given at all.
 */
export function isInteractiveRun(options: SetOptions): boolean {
  return Boolean(options.interactive) || !hasSetting(options);
}

function pairingError(pairing: OptionPairing): CliError {
  return new CliError({
    title: `${SET_OPTION_FLAGS[pairing.given]} needs ${SET_OPTION_FLAGS[pairing.missing]}`,
    reason: pairing.reason,
    fixes: [`Example: ${getProcessPalette().cyan(LEVEL_FORMAT_EXAMPLE)}`],
    exitCode: USAGE_EXIT_CODE,
  });
}

function oppositeError([enable, disable]: [
  SettingOption,
  SettingOption,
]): CliError {
  return new CliError({
    title: `${SET_OPTION_FLAGS[enable]} and ${SET_OPTION_FLAGS[disable]} cannot be used together`,
    fixes: ["Pass only one of them"],
    exitCode: USAGE_EXIT_CODE,
  });
}

function emptyValueError(option: SettingOption): CliError {
  return new CliError({
    title: `${SET_OPTION_FLAGS[option]} needs a value`,
    reason: "The value it was given is empty.",
    fixes: [`Pass a value, or leave ${SET_OPTION_FLAGS[option]} out`],
    exitCode: USAGE_EXIT_CODE,
  });
}

function missingTerminalError(): NeedsInputError {
  const palette = getProcessPalette();
  return new NeedsInputError({
    command: SET_COMMAND,
    flags: [SET_OPTION_FLAGS.enable],
    fixes: [
      `Pass the settings to change as flags, e.g. ${palette.cyan(`${SET_COMMAND} ${SET_OPTION_FLAGS.enable}`)}`,
      `Run ${palette.cyan(`${SET_COMMAND} --help`)} to list them`,
    ],
  });
}

/**
 * Rejects a command line that cannot be carried out, before any work: an
 * option given without the one it goes with or together with its opposite, an
 * empty module name or date format, or an interactive run (asked with
 * `--interactive` or implied by giving no setting) when nobody can answer its
 * questions. An empty `--format` is valid: it restores the built-in format.
 */
export function assertSetUsage(options: SetOptions, prompter: Prompter): void {
  const brokenPairing = OPTION_PAIRINGS.find(
    (pairing) =>
      options[pairing.given] !== undefined &&
      options[pairing.missing] === undefined,
  );
  if (brokenPairing) {
    throw pairingError(brokenPairing);
  }
  const opposites = OPPOSITE_OPTIONS.find(
    ([enable, disable]) => options[enable] && options[disable],
  );
  if (opposites) {
    throw oppositeError(opposites);
  }
  const emptyOption = NON_EMPTY_OPTIONS.find(
    (option) => options[option] === "",
  );
  if (emptyOption) {
    throw emptyValueError(emptyOption);
  }
  if (isInteractiveRun(options) && !prompter.isInteractive) {
    throw missingTerminalError();
  }
}
