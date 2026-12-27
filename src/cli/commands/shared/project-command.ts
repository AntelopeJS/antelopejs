import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import type { Command } from "commander";

import { DEFAULT_ENV, LAUNCH_ENVIRONMENT_VARIABLE } from "../../../core/config";
import { NodeFileSystem } from "../../../core/filesystem";
import {
  CliError,
  getProcessPalette,
  reportCliError,
  Spinner,
  USAGE_EXIT_CODE,
} from "../../../core/output";
import { readConfig } from "../../common";
import { verboseChannelsOf } from "../../options";

export interface ProjectCommandOptions {
  project: string;
  env?: string;
  verbose?: string[];
}

export interface ProjectContext {
  config: AntelopeConfig;
  environment: string;
  environmentConfig: Partial<AntelopeConfig>;
}

const DEFAULT_PROJECT_NAME = "unnamed";
const PROJECT_INIT_COMMAND = "ajs project init <project-name>";

export function resolveInheritedVerbose(
  command: Command,
  verbose?: string[],
): string[] | undefined {
  if (verbose) {
    return verbose;
  }
  const root = command.parent?.parent;
  return root ? verboseChannelsOf(root) : undefined;
}

export function listKnownEnvironments(config: AntelopeConfig): string[] {
  return [DEFAULT_ENV, ...Object.keys(config.environments ?? {})];
}

function projectNotFoundError(projectFolder: string): CliError {
  return new CliError({
    title: `No AntelopeJS project found at ${projectFolder}`,
    fixes: [
      `Run ${getProcessPalette().cyan(PROJECT_INIT_COMMAND)} to create one, or pass --project <path>`,
    ],
  });
}

function isSetByLaunchVariable(environment: string): boolean {
  return process.env[LAUNCH_ENVIRONMENT_VARIABLE] === environment;
}

function selectEnvironmentFix(environment: string): string {
  return isSetByLaunchVariable(environment)
    ? `'${environment}' is set by ${LAUNCH_ENVIRONMENT_VARIABLE}: change it (or pass --env) to one of them`
    : "Pass one of them with --env";
}

function unknownEnvironmentError(
  config: AntelopeConfig,
  environment: string,
): CliError {
  return new CliError({
    title: `Unknown environment '${environment}'`,
    reason: `Known environments: ${listKnownEnvironments(config).join(", ")}`,
    fixes: [
      `${selectEnvironmentFix(environment)}, or add an "environments.${environment}" entry to the project configuration`,
    ],
    exitCode: USAGE_EXIT_CODE,
  });
}

function findEnvironmentConfig(
  config: AntelopeConfig,
  environment: string,
): Partial<AntelopeConfig> | undefined {
  return environment === DEFAULT_ENV
    ? config
    : config.environments && Object.hasOwn(config.environments, environment)
      ? config.environments[environment]
      : undefined;
}

function resolveEnvironmentConfig(
  config: AntelopeConfig,
  environment: string,
): Partial<AntelopeConfig> {
  const environmentConfig = findEnvironmentConfig(config, environment);
  if (environmentConfig) {
    return environmentConfig;
  }
  if (!config.environments) {
    return config;
  }
  throw unknownEnvironmentError(config, environment);
}

/**
 * Reads the project configuration for the requested environment and checks
 * that environment before the command does any work. The known environments
 * are `default` and the keys of `environments`; a configuration that declares
 * no `environments` accepts any name and uses its base configuration. Throws a
 * {@link CliError} when the folder holds no project, or a usage error listing
 * the known environments when the environment is unknown.
 */
export async function resolveProjectContext(
  projectFolder: string,
  requestedEnvironment?: string,
): Promise<ProjectContext> {
  const environment = requestedEnvironment || DEFAULT_ENV;
  const config = await readConfig(
    projectFolder,
    new NodeFileSystem(),
    environment,
  );
  if (!config) {
    throw projectNotFoundError(projectFolder);
  }
  const environmentConfig = resolveEnvironmentConfig(config, environment);
  return { config, environment, environmentConfig };
}

export async function findProject(
  projectFolder: string,
  environment?: string,
): Promise<ProjectContext> {
  const checkSpinner = new Spinner(
    `Looking for AntelopeJS project at ${getProcessPalette().dim(projectFolder)}`,
  );
  await checkSpinner.start();

  try {
    const context = await resolveProjectContext(projectFolder, environment);
    const projectName = context.config.name || DEFAULT_PROJECT_NAME;
    await checkSpinner.succeed(
      `Found project: ${getProcessPalette().bold(projectName)}`,
    );
    return context;
  } catch (err) {
    await checkSpinner.stop();
    throw err;
  }
}

export async function validateProjectExists(
  projectFolder: string,
  environment?: string,
): Promise<boolean> {
  try {
    await findProject(projectFolder, environment);
    return true;
  } catch (err) {
    if (!(err instanceof CliError)) {
      throw err;
    }
    reportCliError(err);
    return false;
  }
}
