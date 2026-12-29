import type { Command } from "commander";

import { DEFAULT_ENV } from "../../../core/config";
import { reportFailure } from "../../../core/output";
import type { BuildLaunchOptions } from "../../../types";
import { startFailureExitCode, startFromBuild } from "../../production-start";
import {
  type ProjectCommandOptions,
  withInheritedVerbose,
} from "../shared/project-command";

type StartCommandOptions = ProjectCommandOptions & BuildLaunchOptions;

export async function runStart(
  this: Command,
  options: StartCommandOptions,
): Promise<void> {
  const commandOptions = withInheritedVerbose(this, options);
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
