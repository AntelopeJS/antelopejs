import { getProcessPalette } from "../../../../core/output";
import { isLevelName, levelMap } from "../../../../logging";
import type { LoggingDraft, ModuleTrackingDraft } from "./logging-draft";

export interface SetOptions {
  project: string;
  env?: string;
  enable?: boolean;
  disable?: boolean;
  enableModuleTracking?: boolean;
  disableModuleTracking?: boolean;
  includeModule?: string;
  excludeModule?: string;
  removeInclude?: string;
  removeExclude?: string;
  interactive?: boolean;
  level?: string;
  format?: string;
  dateFormat?: string;
}

export interface OperationResult {
  isChange: boolean;
  message: string;
}

type ModuleListKey = keyof Pick<ModuleTrackingDraft, "includes" | "excludes">;

const DEFAULT_FORMATTER_LEVEL = "default";

export const FORMATTER_LEVELS = [
  ...Object.keys(levelMap),
  DEFAULT_FORMATTER_LEVEL,
];

const MODULE_LIST_NAMES: Record<ModuleListKey, string> = {
  includes: "include list",
  excludes: "exclude list",
};

export function formatterKeyOf(level: string): string {
  return isLevelName(level) ? String(levelMap[level]) : DEFAULT_FORMATTER_LEVEL;
}

function toggle(
  label: string,
  current: boolean,
  wanted: boolean,
  write: () => void,
): OperationResult {
  const state = wanted ? "enabled" : "disabled";
  if (current === wanted) {
    return { isChange: false, message: `${label} is already ${state}` };
  }
  write();
  return { isChange: true, message: `${label} ${state}` };
}

function toggleLogging(logging: LoggingDraft, wanted: boolean) {
  return toggle("Logging", logging.enabled, wanted, () => {
    logging.enabled = wanted;
  });
}

function toggleModuleTracking(logging: LoggingDraft, wanted: boolean) {
  const tracking = logging.moduleTracking;
  return toggle("Module tracking", tracking.enabled, wanted, () => {
    tracking.enabled = wanted;
  });
}

function assign(
  label: string,
  current: string,
  wanted: string,
  write: () => void,
): OperationResult {
  if (current === wanted) {
    return {
      isChange: false,
      message: `${label} is already ${getProcessPalette().dim(wanted)}`,
    };
  }
  write();
  return {
    isChange: true,
    message: `Set ${label} to ${getProcessPalette().dim(wanted)}`,
  };
}

function setDateFormat(logging: LoggingDraft, dateFormat: string) {
  return assign("date format", logging.dateFormat, dateFormat, () => {
    logging.dateFormat = dateFormat;
  });
}

function setLevelFormat(logging: LoggingDraft, level: string, format: string) {
  const key = formatterKeyOf(level);
  const label = `${getProcessPalette().bold(level.toUpperCase())} format`;
  return assign(label, logging.formatter[key] ?? "", format, () => {
    logging.formatter[key] = format;
  });
}

function addModule(
  logging: LoggingDraft,
  listKey: ModuleListKey,
  module: string,
): OperationResult {
  const list = logging.moduleTracking[listKey];
  const listName = MODULE_LIST_NAMES[listKey];
  if (list.includes(module)) {
    return {
      isChange: false,
      message: `${getProcessPalette().bold(module)} is already in the ${listName}`,
    };
  }
  list.push(module);
  return {
    isChange: true,
    message: `Added ${getProcessPalette().bold(module)} to the ${listName}`,
  };
}

function removeModule(
  logging: LoggingDraft,
  listKey: ModuleListKey,
  module: string,
): OperationResult {
  const list = logging.moduleTracking[listKey];
  const listName = MODULE_LIST_NAMES[listKey];
  const index = list.indexOf(module);
  if (index === -1) {
    return {
      isChange: false,
      message: `${getProcessPalette().bold(module)} is not in the ${listName}`,
    };
  }
  list.splice(index, 1);
  return {
    isChange: true,
    message: `Removed ${getProcessPalette().bold(module)} from the ${listName}`,
  };
}

/**
 * Applies every setting given on the command line to the draft, in a fixed
 * order, and describes each one: a change, or the reason it changes nothing.
 */
export function applySetOptions(
  logging: LoggingDraft,
  options: SetOptions,
): OperationResult[] {
  const results: OperationResult[] = [];
  if (options.enable) {
    results.push(toggleLogging(logging, true));
  }
  if (options.disable) {
    results.push(toggleLogging(logging, false));
  }
  if (options.enableModuleTracking) {
    results.push(toggleModuleTracking(logging, true));
  }
  if (options.disableModuleTracking) {
    results.push(toggleModuleTracking(logging, false));
  }
  if (options.dateFormat) {
    results.push(setDateFormat(logging, options.dateFormat));
  }
  if (options.includeModule) {
    results.push(addModule(logging, "includes", options.includeModule));
  }
  if (options.excludeModule) {
    results.push(addModule(logging, "excludes", options.excludeModule));
  }
  if (options.removeInclude) {
    results.push(removeModule(logging, "includes", options.removeInclude));
  }
  if (options.removeExclude) {
    results.push(removeModule(logging, "excludes", options.removeExclude));
  }
  if (options.level) {
    results.push(setLevelFormat(logging, options.level, options.format ?? ""));
  }
  return results;
}
