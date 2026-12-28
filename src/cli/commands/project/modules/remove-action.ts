import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { ConfigLoader, TS_CONFIG_FILE } from "../../../../core/config";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  error,
  FAILURE_EXIT_CODE,
  getProcessPalette,
  getProcessUi,
  info,
  pluralize,
  type NextStep,
} from "../../../../core/output";
import { writeConfig } from "../../../common";
import { formatNames } from "../../shared/names";
import { scopedCommand } from "../../shared/next-steps";
import { resolveProjectContext } from "../../shared/project-command";
import { pruneModuleLocks } from "./module-locks";

const INSTALL_COMMAND = "ajs project modules install";
const INSTALL_DESCRIPTION = "check that every interface is still implemented";
const FOLDER_MODULE_PREFIX = ":";

function removeModule(
  envModules: NonNullable<AntelopeConfig["modules"]>,
  module: string,
): string {
  const key = Object.hasOwn(envModules, module)
    ? module
    : `${FOLDER_MODULE_PREFIX}${module}`;
  delete envModules[key];
  return key;
}

function removalNextSteps(
  remainingModules: string[],
  options: RemoveOptions,
): NextStep[] {
  if (remainingModules.length === 0) {
    return [];
  }
  return [
    {
      command: scopedCommand(INSTALL_COMMAND, options),
      description: INSTALL_DESCRIPTION,
    },
  ];
}

interface RemoveOptions {
  project: string;
  env?: string;
  force: boolean;
}

function isDeclared(module: string, declared: string[]): boolean {
  return (
    declared.includes(module) ||
    declared.includes(`${FOLDER_MODULE_PREFIX}${module}`)
  );
}

interface MissingModules {
  /** Not in the project at all. */
  unknown: string[];
  /** Declared by the base configuration, not by the environment. */
  inherited: string[];
}

function rejectMissingModules(
  { unknown, inherited }: MissingModules,
  modules: string[],
  envModules: NonNullable<AntelopeConfig["modules"]>,
  environment: string,
  force: boolean,
): boolean {
  const missingCount = unknown.length + inherited.length;
  if (missingCount < modules.length && (missingCount === 0 || force)) {
    return false;
  }
  if (inherited.length > 0) {
    error(
      `Environment ${environment} does not declare ${formatNames(inherited)}`,
    );
    info("The base configuration does. Remove them there, without --env");
  }
  if (unknown.length === modules.length) {
    error("None of the specified modules are installed in this project.");
    info(`Available modules: ${formatNames(Object.keys(envModules))}`);
  } else if (unknown.length > 0) {
    error(
      `The following modules are not present in the project: ${formatNames(unknown)}`,
    );
  }
  return true;
}

function reportNoOwnModules(environment: string, inherited: string[]): void {
  if (inherited.length === 0) {
    error("No modules installed in this environment");
    return;
  }
  error(`Environment ${environment} declares no module of its own`);
  info(
    `Its modules come from the base configuration: ${formatNames(inherited)}. Remove them there, without --env`,
  );
}

function reportRemoval(
  modules: string[],
  { unknown, inherited }: MissingModules,
): void {
  modules.forEach((module) => {
    const name = getProcessPalette().bold(module);
    if (unknown.includes(module)) {
      getProcessUi().message("skip", `Skipped ${name}: not in the project`);
    } else if (inherited.includes(module)) {
      getProcessUi().message(
        "skip",
        `Skipped ${name}: declared in the base configuration`,
      );
    } else {
      getProcessUi().message("success", `Removed ${name}`);
    }
  });
}

export async function projectModulesRemoveCommand(
  modules: string[],
  options: RemoveOptions,
) {
  const startedAt = Date.now();
  const {
    config,
    environment,
    environmentConfig: env,
  } = await resolveProjectContext(options.project, options.env);
  const envModules = env.modules ?? {};
  const loader = new ConfigLoader(new NodeFileSystem());
  const antelopeConfig = await loader.load(options.project, environment);
  if (Object.keys(envModules).length === 0) {
    reportNoOwnModules(environment, Object.keys(antelopeConfig.modules));
    process.exitCode = FAILURE_EXIT_CODE;
    return;
  }
  const requested = [...new Set(modules)];
  const own = Object.keys(envModules);
  const loaded = Object.keys(antelopeConfig.modules);
  const missingModules = requested.filter((module) => !isDeclared(module, own));
  const missing = {
    unknown: missingModules.filter((module) => !isDeclared(module, loaded)),
    inherited: missingModules.filter((module) => isDeclared(module, loaded)),
  };
  if (
    rejectMissingModules(
      missing,
      requested,
      envModules,
      environment,
      options.force,
    )
  ) {
    process.exitCode = FAILURE_EXIT_CODE;
    return;
  }

  const removedKeys = requested
    .filter((module) => !missingModules.includes(module))
    .map((module) => removeModule(envModules, module));
  await writeConfig(options.project, config);
  reportRemoval(requested, missing);
  await pruneModuleLocks(options.project, config);
  const remainingModules = Object.keys(antelopeConfig.modules).filter(
    (m) => !removedKeys.includes(m),
  );
  getProcessUi().summary({
    headline: `${pluralize(removedKeys.length, "module")} removed from ${TS_CONFIG_FILE}`,
    durationMs: Date.now() - startedAt,
    nextSteps: removalNextSteps(remainingModules, options),
  });
}
