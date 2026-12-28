import type { ModuleSourcePackage } from "@antelopejs/interface-core/config";
import { gt, minVersion, satisfies, validRange } from "semver";

import { createLimiter, isObject, isString } from "../../utils";
import type { ExpandedModuleConfig } from "../config";
import {
  CliError,
  type CommandResult,
  ExecError,
  ExecuteFile,
  type PackageManagerName,
  describeFailure,
  getProcessTasks,
  getProcessUi,
  isUpdateCheckDisabled,
  packageManagerExecutable,
  parsePackageInfoOutput,
  pluralize,
  truncate,
  warning,
} from "../output";

export interface OutdatedModule {
  name: string;
  current: string;
  latest: string;
}

const REGISTRY_CLIENT: PackageManagerName = "npm";
const VIEW_ARGUMENT = "view";
const VERSION_ARGUMENTS = ["version"];
const DIST_TAGS_ARGUMENTS = ["dist-tags", "--json"];
const CARET_PREFIX = "^";
const UPDATE_COMMAND = "ajs project modules update";
const SLOW_CHECK_THRESHOLD_MS = 15_000;
const MAX_REASON_LENGTH = 200;
const MAX_CONCURRENT_LOOKUPS = 5;

const RANGE_PREFIX_PATTERN = /^[\^~]/;
const BUMPABLE_SPEC_PATTERN =
  /^(?:[\^~]=?v?\d+(?:\.\d+){0,2}|=?v?\d+\.\d+\.\d+)(?:[-+][\w.+-]+)?$/;

/**
 * Whether `modules update` leaves `currentSpec` as it is for `latest`: it
 * already accepts `latest`, it starts above `latest`, as a pin to a
 * prerelease does, or it is a range other than an exact, `^` or `~` version,
 * such as `>=0.20.2 <0.21.0` or the partial `1.2`, whose bound the
 * configuration sets.
 */
export function isUpToDate(currentSpec: string, latest: string): boolean {
  if (currentSpec === latest) {
    return true;
  }
  const range = validRange(currentSpec);
  if (range === null || !BUMPABLE_SPEC_PATTERN.test(currentSpec)) {
    return true;
  }
  const lowest = minVersion(range);
  return satisfies(latest, range) || (lowest !== null && gt(lowest, latest));
}

export function bumpVersionSpec(currentSpec: string, latest: string): string {
  const prefix = currentSpec.match(RANGE_PREFIX_PATTERN)?.[0] ?? "";
  return `${prefix}${latest}`;
}

export function toFloatingSpec(version: string): string {
  return `${CARET_PREFIX}${version}`;
}

/**
 * Runs `npm view` on a package. With `background`, the lookup does not keep
 * the process alive, and aborting the signal terminates it.
 */
async function viewPackage(
  packageName: string,
  fieldArguments: string[],
  background?: AbortSignal,
): Promise<CommandResult> {
  const executable = packageManagerExecutable(REGISTRY_CLIENT);
  const args = [VIEW_ARGUMENT, packageName, ...fieldArguments];
  const result = await ExecuteFile(executable, args, {
    signal: background,
    unref: background !== undefined,
  });
  if (result.code !== 0) {
    throw new ExecError({
      ...result,
      command: [executable, ...args].join(" "),
    });
  }
  return result;
}

function isStringEntry(entry: [string, unknown]): entry is [string, string] {
  return isString(entry[1]);
}

export async function fetchDistTags(
  packageName: string,
): Promise<Record<string, string>> {
  const result = await viewPackage(packageName, DIST_TAGS_ARGUMENTS);
  const parsed: unknown = JSON.parse(result.stdout);
  const entries = isObject(parsed) ? Object.entries(parsed) : [];
  return Object.fromEntries(entries.filter(isStringEntry));
}

export async function validateVersionSpec(
  packageName: string,
  spec: string,
): Promise<void> {
  if (validRange(spec) !== null) {
    return;
  }
  const distTags = await fetchDistTags(packageName);
  if (Object.hasOwn(distTags, spec)) {
    return;
  }
  throw new CliError({
    title: `'${spec}' is neither a valid semver range nor a dist-tag of '${packageName}'`,
  });
}

export async function fetchLatestVersion(
  packageName: string,
  background?: AbortSignal,
): Promise<string> {
  const result = await viewPackage(packageName, VERSION_ARGUMENTS, background);
  return parsePackageInfoOutput(result.stdout);
}

function whenAborted(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Looks up the latest version of every package. At most five lookups run at
 * once, since each is an npm process. Aborting `background` terminates the
 * lookups still running, starts none of the others and stops waiting for them.
 */
function fetchLatestVersions(
  packageNames: string[],
  background?: AbortSignal,
): Promise<PromiseSettledResult<string>[]> {
  const limit = createLimiter(MAX_CONCURRENT_LOOKUPS);
  return Promise.race([
    Promise.allSettled(
      packageNames.map((packageName) =>
        limit(async () => {
          background?.throwIfAborted();
          return fetchLatestVersion(packageName, background);
        }),
      ),
    ),
    whenAborted(background).then(() => []),
  ]);
}

/**
 * {@link fetchLatestVersions} as one transient task: its line disappears once
 * the registry answered, the results speak for it.
 */
async function awaitLatestVersions(
  packageNames: string[],
): Promise<PromiseSettledResult<string>[]> {
  const task = getProcessTasks().start(
    `Checking ${pluralize(packageNames.length, "module")} on npm`,
  );
  const slowWarning = setTimeout(() => {
    warning(
      "Module version check is taking longer than expected: the npm registry may be slow or unreachable. " +
        "Set NPM_CONFIG_FETCH_RETRIES=0 to fail fast.",
    );
  }, SLOW_CHECK_THRESHOLD_MS);
  try {
    return await fetchLatestVersions(packageNames);
  } finally {
    clearTimeout(slowWarning);
    task.dismiss();
  }
}

type ModuleEntry = [string, ExpandedModuleConfig];

type PackageModuleEntry = [
  string,
  ExpandedModuleConfig & { source: ModuleSourcePackage },
];

function isPackageModule(entry: ModuleEntry): entry is PackageModuleEntry {
  return entry[1].source?.type === "package";
}

/** What {@link checkOutdatedModules} found. */
export interface OutdatedCheck {
  outdated: OutdatedModule[];
  /** How many package modules the registry gave no latest version for. */
  uncheckedCount: number;
}

function collectOutdatedModules(
  packageModules: PackageModuleEntry[],
  results: PromiseSettledResult<string>[],
): OutdatedCheck {
  const outdated = packageModules.reduce<OutdatedModule[]>(
    (found, [name, info], index) => {
      const result = results[index];
      const { source } = info;
      if (result.status === "rejected") {
        const truncated = truncate(
          describeFailure(result.reason, false).title,
          MAX_REASON_LENGTH,
          getProcessUi().symbols.ellipsis,
        );
        warning(
          `Could not check latest version of ${source.package}: ${truncated}`,
        );
        return found;
      }
      if (result.value && !isUpToDate(source.version, result.value)) {
        found.push({ name, current: source.version, latest: result.value });
      }
      return found;
    },
    [],
  );
  return {
    outdated,
    uncheckedCount: results.filter(({ status }) => status === "rejected")
      .length,
  };
}

/**
 * The package modules whose latest version on npm is outside of the range
 * they are configured with. A check in the `background` shows no progress and
 * does not keep the process alive. Aborting that signal cancels it: it returns
 * at once, without waiting for the registry, and finds nothing outdated.
 */
export async function checkOutdatedModules(
  modules: Record<string, ExpandedModuleConfig>,
  background?: AbortSignal,
): Promise<OutdatedCheck> {
  const packageModules = Object.entries(modules).filter(isPackageModule);
  if (packageModules.length === 0 || background?.aborted) {
    return { outdated: [], uncheckedCount: 0 };
  }

  const packageNames = packageModules.map(([, info]) => info.source.package);
  const results = await (background
    ? fetchLatestVersions(packageNames, background)
    : awaitLatestVersions(packageNames));
  return background?.aborted
    ? { outdated: [], uncheckedCount: 0 }
    : collectOutdatedModules(packageModules, results);
}

/**
 * Warns when {@link checkOutdatedModules} finds an update. With
 * `AJS_NO_UPDATE_CHECK` set, it does not ask the registry.
 */
export async function warnOutdatedModules(
  modules: Record<string, ExpandedModuleConfig>,
  background?: AbortSignal,
): Promise<void> {
  if (isUpdateCheckDisabled()) {
    return;
  }
  const { outdated } = await checkOutdatedModules(modules, background);
  if (outdated.length === 0) {
    return;
  }
  warning(
    `${outdated.length} module(s) have updates available.` +
      ` Run '${UPDATE_COMMAND}' to upgrade.`,
  );
}

/**
 * Starts {@link warnOutdatedModules} without waiting for the registry. The
 * check ends, and terminates its npm processes, once `stopping` is aborted or
 * the process exits.
 */
export function startOutdatedModulesCheck(
  modules: Record<string, ExpandedModuleConfig>,
  stopping: AbortSignal,
): void {
  const exiting = new AbortController();
  const cancel = () => exiting.abort();
  process.once("exit", cancel);
  void warnOutdatedModules(
    modules,
    AbortSignal.any([stopping, exiting.signal]),
  ).finally(() => process.removeListener("exit", cancel));
}
