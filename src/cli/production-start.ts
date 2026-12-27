import "../interface-core-guard";
import path from "node:path";
import { parseArgs } from "node:util";

import { DEFAULT_ENV, LAUNCH_ENVIRONMENT_VARIABLE } from "../core/config";
import {
  BUILD_MODULE_SET_CHANGED_EXIT_CODE,
  FAILURE_EXIT_CODE,
  USAGE_EXIT_CODE,
  normalizeVerboseArguments,
} from "../core/output";
import { launchFromBuild } from "../core/repl";
import { findBuildModuleSetChange } from "../core/runtime";

export interface ProductionStartOptions {
  env: string;
  project: string;
  refreshConfig: boolean;
  verbose?: string[];
}

function parseVerbose(value?: string): string[] | undefined {
  if (!value) {
    return undefined;
  }
  return value.replaceAll(/%/g, "*").split(",");
}

/**
 * The options of `ajs project start`. `-c, --concurrency` is accepted and
 * ignored, so a script that still passes it keeps running. `-q, --quiet` and
 * `--no-color` are only accepted here: the output layer reads them from the
 * command line of the process, for every command.
 */
export function parseProductionStartArgs(
  args: string[],
): ProductionStartOptions {
  const { values } = parseArgs({
    args: normalizeVerboseArguments(args),
    options: {
      project: { type: "string", short: "p" },
      env: { type: "string", short: "e" },
      concurrency: { type: "string", short: "c" },
      verbose: { type: "string" },
      quiet: { type: "boolean", short: "q" },
      "no-color": { type: "boolean" },
      "refresh-config": { type: "boolean" },
    },
  });
  return {
    project: path.resolve(
      values.project ?? process.env.ANTELOPEJS_PROJECT ?? process.cwd(),
    ),
    env: values.env ?? process.env[LAUNCH_ENVIRONMENT_VARIABLE] ?? DEFAULT_ENV,
    verbose: parseVerbose(values.verbose ?? process.env.ANTELOPEJS_VERBOSE),
    refreshConfig: values["refresh-config"] ?? false,
  };
}

export async function startFromBuild(
  options: ProductionStartOptions,
): Promise<void> {
  await launchFromBuild(options.project, options.env, {
    verbose: options.verbose,
    refreshConfig: options.refreshConfig,
  });
}

/**
 * Exit code a failed `ajs project start` reports, telling a module set that
 * no longer matches the build apart from any other failure.
 */
export function startFailureExitCode(cause: unknown): number {
  return findBuildModuleSetChange(cause)
    ? BUILD_MODULE_SET_CHANGED_EXIT_CODE
    : FAILURE_EXIT_CODE;
}

function parseArgsOrReportUsage(
  args: string[],
): ProductionStartOptions | undefined {
  try {
    return parseProductionStartArgs(args);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = USAGE_EXIT_CODE;
    return undefined;
  }
}

export async function runProductionStart(args: string[]): Promise<void> {
  const options = parseArgsOrReportUsage(args);
  if (!options) {
    return;
  }
  try {
    await startFromBuild(options);
  } catch (error) {
    const moduleSetChange = findBuildModuleSetChange(error);
    if (!moduleSetChange) {
      throw error;
    }
    process.stderr.write(`${moduleSetChange.message}\n`);
    process.exitCode = BUILD_MODULE_SET_CHANGED_EXIT_CODE;
  }
}
