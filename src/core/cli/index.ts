#!/usr/bin/env node

import { enableCompileCache } from "node:module";

import {
  helpAsPluginArguments,
  parsePluginInvocation,
} from "../../cli/plugin-arguments";

const START_COMMAND = "start";
const PROJECT_COMMAND = "project";
const OPTION_PREFIX = "-";
const FULL_CLI_FLAGS = ["-h", "--help", "-v", "--version"];
const CLOSED_PIPE_CODE = "EPIPE";

/**
 * Whether the arguments run `ajs project start`, which launches the build
 * artifact without loading the development CLI. Its help and the version are
 * left to the development CLI so that they read the same for every command.
 */
export function isProductionStartInvocation(args: string[]): boolean {
  return (
    args[0] === PROJECT_COMMAND &&
    args[1] === START_COMMAND &&
    !args.some((arg) => FULL_CLI_FLAGS.includes(arg))
  );
}

async function isCoreCommand(command: string): Promise<boolean> {
  const { coreCommandNames } = await import("../../cli/full-cli");
  return coreCommandNames().includes(command);
}

/**
 * Runs the command line as a plugin when it names one, `ajs help <plugin>`
 * included: the plugin prints its own help.
 */
async function delegateToPluginCommand(args: string[]): Promise<boolean> {
  const pluginArgs = helpAsPluginArguments(args);
  const command = parsePluginInvocation(pluginArgs).args[0];
  if (!command || command.startsWith(OPTION_PREFIX)) {
    return false;
  }
  const { findOfficialPlugin } = await import("../../cli/plugin-registry");
  if (!findOfficialPlugin(command) && (await isCoreCommand(command))) {
    return false;
  }
  const { delegateToPlugin } = await import("../../cli/plugin");
  const result = await delegateToPlugin(pluginArgs);
  if (!result.isDelegated) {
    return false;
  }
  process.exitCode = result.exitCode;
  return true;
}

export async function runCLI(
  args: string[] = process.argv.slice(2),
): Promise<void> {
  if (isProductionStartInvocation(args)) {
    const { runProductionStart } = await import("../../cli/production-start");
    await runProductionStart(args.slice(2));
    return;
  }
  if (await delegateToPluginCommand(args)) {
    return;
  }
  const fullCLI = await import("../../cli/full-cli");
  await fullCLI.runCLI();
}

/**
 * Lets the process go on when the reader of its output closed it, as `head`
 * does once it has its lines: what is left to print has no reader.
 */
function ignoreClosedPipe(error: NodeJS.ErrnoException): void {
  if (error.code !== CLOSED_PIPE_CODE) {
    throw error;
  }
}

async function runCLIAsMain(): Promise<void> {
  process.stdout.on("error", ignoreClosedPipe);
  process.stderr.on("error", ignoreClosedPipe);
  const { runWithErrorBoundary } = await import("../output").then(
    (entry) => entry.boundaryModule,
  );
  await runWithErrorBoundary(() => runCLI());
  const { forceExitOnFailure } = await import("../../cli/failure-exit");
  forceExitOnFailure();
}

if (require.main === module) {
  enableCompileCache?.();
  void runCLIAsMain();
}
