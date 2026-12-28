import type {
  AntelopeConfig,
  AntelopeModuleConfig,
  ModuleSource,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";

import type { ExpandedModuleConfig } from "../../../../core/config";
import { ConfigLoader, TS_CONFIG_FILE } from "../../../../core/config";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  bumpVersionSpec,
  checkOutdatedModules,
  isUpToDate,
  type OutdatedModule,
} from "../../../../core/modules";
import {
  error as errorUI,
  FAILURE_EXIT_CODE,
  getProcessUi,
  info,
  pluralize,
  type NextStep,
} from "../../../../core/output";
import { isString } from "../../../../utils";
import { assertConfigWritable, writeConfig } from "../../../common";
import { formatNames } from "../../shared/names";
import {
  isChangedLock,
  type LockedModule,
  pruneModuleLocks,
  refreshModuleLocks,
} from "./module-locks";
import { assertRunningCoreMatchesProject } from "./fix-core-guard";
import { checkInterfaceVersions } from "./interface-check";
import { scopedCommand } from "../../shared/next-steps";
import { resolveProjectContext } from "../../shared/project-command";

interface UpdateOptions {
  project: string;
  env?: string;
  dryRun: boolean;
  fix?: boolean;
}

const PACKAGE_SOURCE_TYPE = "package";

function isPackageSource(source: ModuleSource): source is ModuleSourcePackage {
  return source.type === PACKAGE_SOURCE_TYPE;
}

/**
 * Writes the new versions into `envModules`. `fileModules` are the modules as
 * the configuration file declares them, without the values `envOverrides` read
 * from the environment of this run, which stay out of the file.
 */
function applyUpdates(
  envModules: NonNullable<AntelopeConfig["modules"]>,
  outdated: OutdatedModule[],
  fileModules: Record<string, ExpandedModuleConfig>,
): void {
  const configured = new Map(Object.entries(fileModules));
  for (const entry of outdated) {
    const module = configured.get(entry.name);
    if (
      !module ||
      !isPackageSource(module.source) ||
      isUpToDate(module.source.version, entry.latest)
    ) {
      continue;
    }
    envModules[entry.name] = bumpedEntry(
      Object.hasOwn(envModules, entry.name)
        ? envModules[entry.name]
        : undefined,
      {
        ...module.source,
        version: bumpVersionSpec(module.source.version, entry.latest),
      },
    );
  }
}

/**
 * The configured entry of a package module with only its version changed, in
 * the shape it was written: a version string, or a `version` field on an entry
 * without `source`. Any other entry, an environment entry that inherits its
 * source included, gets `source`, which wins over a `version` merged from the
 * base configuration.
 */
function bumpedEntry(
  configured: string | AntelopeModuleConfig | undefined,
  source: ModuleSourcePackage,
): string | AntelopeModuleConfig {
  if (isString(configured)) {
    return source.version;
  }
  if (configured?.version !== undefined && configured.source === undefined) {
    return { ...configured, version: source.version };
  }
  return { ...configured, source };
}

/**
 * The package modules of `selected`, at the version `modules update` moves
 * them to.
 */
function lockedModules(
  selected: Record<string, ExpandedModuleConfig>,
  outdated: OutdatedModule[],
): LockedModule[] {
  return Object.entries(selected).flatMap(([id, { source }]) => {
    if (!isPackageSource(source)) {
      return [];
    }
    const update = outdated.find((entry) => entry.name === id);
    const version = update
      ? bumpVersionSpec(update.current, update.latest)
      : source.version;
    return [{ id, source: { ...source, version } }];
  });
}

const UPDATE_COMMAND = "ajs project modules update";
const DEV_COMMAND = "ajs project dev";

interface UpdateReport {
  modules: string[];
  outdated: OutdatedModule[];
  checkedCount: number;
  uncheckedCount: number;
  changedLocks: number;
  keptLocks: number;
  options: UpdateOptions;
  durationMs: number;
  cannotStart: boolean;
}

function countPackageModules(
  modules: Record<string, ExpandedModuleConfig>,
): number {
  return Object.values(modules).filter(
    (module) => module.source?.type === PACKAGE_SOURCE_TYPE,
  ).length;
}

/** The modules `update` kept because another run uses their folder, such as `1 module kept as another run uses it`. */
function keptNote(report: UpdateReport): string[] {
  if (report.keptLocks === 0) {
    return [];
  }
  const pronoun = report.keptLocks === 1 ? "it" : "them";
  return [
    `${pluralize(report.keptLocks, "module")} kept as another run uses ${pronoun}`,
  ];
}

/** The modules npm gave no latest version for, such as `1 module not checked`. */
function uncheckedNote({ uncheckedCount }: UpdateReport): string[] {
  return uncheckedCount > 0
    ? [`${pluralize(uncheckedCount, "module")} not checked`]
    : [];
}

function updateHeadline(report: UpdateReport): string {
  const count = pluralize(report.outdated.length, "module");
  const unchecked = uncheckedNote(report);
  if (report.outdated.length > 0) {
    const { separator } = getProcessUi().symbols;
    return report.options.dryRun
      ? `Dry run: ${[`${count} can be updated`, ...unchecked].join(", ")}${separator}${TS_CONFIG_FILE} unchanged`
      : [
          `${count} updated in ${TS_CONFIG_FILE}`,
          ...keptNote(report),
          ...unchecked,
        ].join(", ");
  }
  if (report.checkedCount === 0 && report.uncheckedCount === 0) {
    return "Nothing to update: no module comes from npm";
  }
  const checked = `${pluralize(report.checkedCount, "npm module")} checked`;
  const outcomes = [
    ...(report.changedLocks > 0
      ? [`${pluralize(report.changedLocks, "module lock")} resolved again`]
      : []),
    ...keptNote(report),
  ];
  if (report.checkedCount === 0) {
    return [
      `Could not check ${pluralize(report.uncheckedCount, "npm module")}`,
      ...outcomes,
    ].join(", ");
  }
  outcomes.push(...unchecked);
  return outcomes.length > 0
    ? `Versions up to date (${checked}), ${outcomes.join(", ")}`
    : `Everything is up to date (${checked})`;
}

function updateNextSteps(report: UpdateReport): NextStep[] {
  if (report.outdated.length === 0 || report.cannotStart) {
    return [];
  }
  if (report.options.dryRun) {
    const command = [UPDATE_COMMAND, ...report.modules].join(" ");
    return [
      {
        command: scopedCommand(command, report.options),
        description: "apply these updates",
      },
    ];
  }
  return [
    {
      command: scopedCommand(DEV_COMMAND, report.options),
      description: "run the project with the new versions",
    },
  ];
}

function displayResults(report: UpdateReport): void {
  const ui = getProcessUi();
  const level = report.options.dryRun ? "info" : "success";
  const verb = report.options.dryRun ? "Would update" : "Updated";
  const palette = ui.palette();
  report.outdated.forEach((entry) =>
    ui.message(
      level,
      `${verb} ${palette.bold(entry.name)} ${palette.dim(entry.current)} ${ui.symbols.arrow} ${bumpVersionSpec(entry.current, entry.latest)}`,
    ),
  );
  ui.summary({
    headline: updateHeadline(report),
    durationMs: report.durationMs,
    nextSteps: updateNextSteps(report),
  });
}

function selectRequestedModules(
  projectModules: Record<string, ExpandedModuleConfig>,
  requested: string[],
): Record<string, ExpandedModuleConfig> | undefined {
  if (requested.length === 0) {
    return projectModules;
  }
  const configured = new Map(Object.entries(projectModules));
  const notFound = requested.filter((name) => !configured.has(name));
  if (notFound.length > 0) {
    errorUI(
      `The following modules are not present in the project: ${formatNames(notFound)}`,
    );
    info(`Available modules: ${formatNames(Object.keys(projectModules))}`);
    process.exitCode = FAILURE_EXIT_CODE;
    return undefined;
  }
  return Object.fromEntries(
    requested.flatMap((name) => {
      const module = configured.get(name);
      return module ? [[name, module]] : [];
    }),
  );
}

export async function updateModules(
  modules: string[],
  options: UpdateOptions,
): Promise<void> {
  assertRunningCoreMatchesProject(options.project, options.fix);
  const startedAt = Date.now();
  const {
    config,
    environment,
    environmentConfig: env,
  } = await resolveProjectContext(options.project, options.env);

  const loader = new ConfigLoader(new NodeFileSystem());
  const antelopeConfig = await loader.load(options.project, environment);
  if (Object.keys({ ...env.modules, ...antelopeConfig.modules }).length === 0) {
    errorUI("No modules installed in this environment");
    process.exitCode = FAILURE_EXIT_CODE;
    return;
  }
  const selectedModules = selectRequestedModules(
    antelopeConfig.modules,
    modules,
  );
  if (!selectedModules) {
    return;
  }

  const { outdated, uncheckedCount } =
    await checkOutdatedModules(selectedModules);
  if (uncheckedCount > 0) {
    process.exitCode = FAILURE_EXIT_CODE;
  }
  let changedLocks = 0;
  let keptLocks = 0;
  if (!options.dryRun) {
    if (outdated.length > 0) {
      const fileConfig = await loader.load(
        options.project,
        environment,
        undefined,
        () => undefined,
      );
      env.modules ??= {};
      applyUpdates(env.modules, outdated, fileConfig.modules);
      await assertConfigWritable(options.project, config);
    }
    const refreshed = await refreshModuleLocks(
      options.project,
      antelopeConfig,
      lockedModules(selectedModules, outdated),
    );
    changedLocks = refreshed.filter(isChangedLock).length;
    keptLocks = refreshed.filter(({ change }) => change === "kept").length;
    if (outdated.length > 0) {
      await writeConfig(options.project, config);
    }
    await pruneModuleLocks(options.project, config);
  }
  const interfaceFailure = options.dryRun
    ? undefined
    : await checkInterfaceVersions({
        ...options,
        environments: [environment],
        command: UPDATE_COMMAND,
        requireProviders: true,
      });
  displayResults({
    modules,
    outdated,
    checkedCount: countPackageModules(selectedModules) - uncheckedCount,
    uncheckedCount,
    changedLocks,
    keptLocks,
    options,
    durationMs: Date.now() - startedAt,
    cannotStart: interfaceFailure !== undefined,
  });
  if (interfaceFailure) {
    throw interfaceFailure;
  }
}
