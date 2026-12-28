import type { Command } from "commander";

import { DEFAULT_ENV } from "../../../core/config";
import { reportFailure } from "../../../core/output";
import type { BuildLaunchOptions } from "../../../types";
import { startFailureExitCode, startFromBuild } from "../../production-start";
import {
  type ProjectCommandOptions,
  resolveInheritedVerbose,
} from "../shared/project-command";

interface StartCommandOptions
  extends ProjectCommandOptions, BuildLaunchOptions {
  project: string;
}

function normalizeOptions(
  command: Command,
  options: StartCommandOptions,
): StartCommandOptions {
  return {
    ...options,
    verbose: resolveInheritedVerbose(command, options.verbose),
  };
}

export async function runStart(
  this: Command,
  options: StartCommandOptions,
): Promise<void> {
  const commandOptions = normalizeOptions(this, options);
  try {
    await startFromBuild({
      project: commandOptions.project,
      env: commandOptions.env ?? DEFAULT_ENV,
      verbose: commandOptions.verbose,
      refreshConfig: commandOptions.refreshConfig ?? false,
    });
  } catch (err) {
    reportFailure(err);
    process.exitCode = startFailureExitCode(err);
  }
}
