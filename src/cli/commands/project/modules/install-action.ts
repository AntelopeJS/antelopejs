import type {
  AntelopeConfig,
  ModuleSource,
  ModuleSourceLocal,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import path from "node:path";

import {
  ConfigLoader,
  TS_CONFIG_FILE,
  type LoadedConfig,
} from "../../../../core/config";
import type { DownloaderRegistry } from "../../../../core/downloaders";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  type ModuleCache,
  ModuleLockStore,
  ModuleManifest,
  reportRecordedLocks,
} from "../../../../core/modules";
import {
  CliError,
  createPrompter,
  describeFailure,
  getProcessPalette,
  getProcessUi,
  info,
  pluralize,
  runTask,
  warning,
  type NextStep,
  type Prompter,
} from "../../../../core/output";
import { findUnresolvedInterfaces } from "../../../../core/resolution";
import { displayNonDefaultGitWarning, resolveGit } from "../../../common";
import {
  loadManifestFromGit,
  type GitManifest,
  type ModuleInterfaceInfo,
} from "../../../git-operations";
import { scopedCommand } from "../../shared/next-steps";
import {
  listKnownEnvironments,
  resolveProjectContext,
} from "../../shared/project-command";
import { addModules, type AddCommandResult } from "./add-action";
import { type Implementations, loadImplementations } from "./implementations";
import { ownVersion } from "./own-version";
import { assertRunningCoreMatchesProject } from "./fix-core-guard";
import { checkInterfaceVersions } from "./interface-check";
import {
  findMissingPackages,
  type MissingPackage,
  missingPackagesError,
} from "./missing-packages";
import { createModuleRegistry, openModuleCache } from "./module-locks";

interface InstallOptions {
  project: string;
  env?: string;
  git?: string;
  yes?: boolean;
  fix?: boolean;
}

export interface UnresolvedImport {
  interfacePackage: string;
  moduleId: string;
  version?: string;
}

interface ConfigAnalyze {
  unresolvedImports: UnresolvedImport[];
  missingPackages: MissingPackage[];
}

export function describeUnresolvedImport(imp: UnresolvedImport): string {
  const version = imp.version ? `@${imp.version}` : "";
  return `${imp.interfacePackage}${version} (required by ${imp.moduleId})`;
}

export function unresolvedImportWarning(
  imp: UnresolvedImport,
  git: string,
): string {
  return `${describeUnresolvedImport(imp)}: no module found implementing it in repository ${git}`;
}

const PACKAGE_SOURCE_TYPE = "package";
const FOLDER_SOURCE_TYPE = "local-folder";
/** The `--mode` of `modules add` for a {@link FOLDER_SOURCE_TYPE} source. */
const FOLDER_MODE = "dir";
const CORE_MODULE_ID = "antelopejs";
const INSTALL_COMMAND = "ajs project modules install";
const YES_FLAG = "--yes";
const DEFAULT_ENVIRONMENT = "default";
const GROUP_KEY_SEPARATOR = ":";
const DEV_COMMAND = "ajs project dev";
const DEV_DESCRIPTION = "run the project with its new modules";

/**
 * Picks the module that implements an interface: the only candidate without
 * asking, otherwise the one the user selects (the first one with `--yes`).
 */
async function chooseImplementation(
  prompter: Prompter,
  interfaceName: string,
  candidates: ModuleInterfaceInfo[],
): Promise<ModuleInterfaceInfo> {
  const [firstCandidate] = candidates;
  if (candidates.length === 1) {
    info(
      `${getProcessPalette().bold(firstCandidate.name)} is the only module implementing ${interfaceName}: selected automatically`,
    );
    return firstCandidate;
  }
  return prompter.select({
    message: `Select a module to add for ${interfaceName}:`,
    flag: YES_FLAG,
    defaultAnswer: firstCandidate,
    choices: candidates.map((candidate) => ({
      value: candidate,
      label: candidate.name,
    })),
  });
}

export function resolveInstallIdentifier(
  source: ModuleSource,
  identifier: string,
): string {
  if (source.type !== PACKAGE_SOURCE_TYPE) {
    return identifier;
  }
  const packageSource: ModuleSource &
    Partial<Pick<ModuleSourcePackage, "version">> = source;
  const version = packageSource.version;
  return version ? `${identifier}@${version}` : identifier;
}

interface ModuleToInstall {
  loaderIdentifier: string;
  source: ModuleSource;
  moduleName: string;
  env: string;
}

async function analyzeConfig(
  projectFolder: string,
  cache: ModuleCache,
  config: LoadedConfig,
  registry: DownloaderRegistry,
  fs: NodeFileSystem,
): Promise<ConfigAnalyze> {
  const disabledExports = new Map<ModuleManifest, Set<string>>();
  const manifests = (
    await Promise.all(
      Object.entries(config.modules).map(async ([name, module]) => {
        const loaded = await registry.load(projectFolder, cache, {
          ...module.source,
          id: name,
        });
        const disabled = new Set(module.disabledExports);
        loaded.forEach((manifest) => disabledExports.set(manifest, disabled));
        return loaded;
      }),
    )
  ).flat();

  try {
    const coreRoot = path.resolve(__dirname, "../../../../..");
    const coreSource = {
      type: "local",
      path: coreRoot,
      id: CORE_MODULE_ID,
    } satisfies ModuleSourceLocal;
    const coreManifest = await ModuleManifest.create(
      coreRoot,
      coreSource,
      CORE_MODULE_ID,
      fs,
    );
    manifests.push(coreManifest);
  } catch {}

  const providers = manifests.map((m) => ({
    name: m.manifest.name,
    implements: m.implements ?? [],
    disabledExports: disabledExports.get(m),
  }));

  const consumers = manifests.map((m) => ({
    id: m.name,
    folder: m.folder,
    dependencies: m.manifest.dependencies ?? {},
    optionalDependencies: m.manifest.optionalDependencies ?? {},
  }));

  const requiredVersions = new Map(
    consumers.map((consumer) => [
      consumer.id,
      { ...consumer.dependencies, ...consumer.optionalDependencies },
    ]),
  );

  const { unresolved } = findUnresolvedInterfaces(providers, consumers);
  return {
    missingPackages: findMissingPackages(
      providers,
      consumers.filter((consumer) => consumer.id !== CORE_MODULE_ID),
    ),
    unresolvedImports: unresolved.map((u) => ({
      interfacePackage: u.interfacePackage,
      moduleId: u.moduleId,
      version: ownVersion(requiredVersions.get(u.moduleId), u.interfacePackage),
    })),
  };
}

/**
 * The local modules of an environment with their install commands, and the
 * variables those commands get: a configuration function can set them.
 */
function localInstalls(config: LoadedConfig): string {
  return JSON.stringify([
    process.env,
    Object.values(config.modules)
      .map(({ source }) => source)
      .filter(({ type }) => type === "local" || type === "local-folder"),
  ]);
}

interface InstallContext {
  options: InstallOptions;
  prompter: Prompter;
  git: string;
  gitManifest: GitManifest;
  fs: NodeFileSystem;
  loader: ConfigLoader;
  registry: DownloaderRegistry;
  locks: ModuleLockStore;
  /** The distinct {@link localInstalls} of the analyzed environments. */
  installs: Set<string>;
  modulesToInstall: ModuleToInstall[];
  unresolvedImportCount: number;
  unimplementedImportCount: number;
}

interface InstallOutcome {
  added: number;
  failed: number;
}

async function createInstallContext(
  options: InstallOptions,
): Promise<InstallContext> {
  const git = await resolveGit(options);
  displayNonDefaultGitWarning(git);
  const gitManifest = await loadManifestFromGit(git);
  const fs = new NodeFileSystem();
  const locks = new ModuleLockStore(options.project, fs);
  return {
    options,
    prompter: createPrompter({
      command: INSTALL_COMMAND,
      acceptsDefaults: options.yes,
      defaultsFlag: YES_FLAG,
    }),
    git,
    gitManifest,
    fs,
    loader: new ConfigLoader(fs),
    registry: createModuleRegistry(locks, "record", fs),
    locks,
    installs: new Set(),
    modulesToInstall: [],
    unresolvedImportCount: 0,
    unimplementedImportCount: 0,
  };
}

function environmentsToAnalyze(
  options: InstallOptions,
  baseConfig: AntelopeConfig,
  environment: string,
): string[] {
  return options.env
    ? [environment]
    : [...new Set(listKnownEnvironments(baseConfig))];
}

async function analyzeEnvironment(
  context: InstallContext,
  env: string,
): Promise<UnresolvedImport[]> {
  const { options, registry, fs } = context;
  const config = await context.loader.load(options.project, env);
  context.installs.add(localInstalls(config));
  const cache = await openModuleCache(options.project, config);
  let analysis: ConfigAnalyze;
  try {
    analysis = await runTask(
      `Analyzing environment ${env}`,
      () => analyzeConfig(options.project, cache, config, registry, fs),
      { done: `Analyzed environment ${env}` },
    );
  } catch (err) {
    const cause = describeFailure(err, false);
    throw new CliError(
      {
        title: `Could not analyze environment ${env}`,
        reason: cause.title,
        fixes: cause.fixes,
      },
      { cause: err },
    );
  }
  if (analysis.missingPackages.length > 0) {
    throw missingPackagesError(env, analysis.missingPackages);
  }
  return analysis.unresolvedImports;
}

async function selectImplementation(
  context: InstallContext,
  env: string,
  imp: UnresolvedImport,
  implementations: Implementations,
): Promise<void> {
  const interfaceName = imp.interfacePackage;
  const candidates = implementations.get(interfaceName) ?? [];
  const names = candidates.map((candidate) => candidate.name);
  const implementing = context.modulesToInstall.filter((module) =>
    names.includes(module.moduleName),
  );
  const [selected] = implementing;
  if (selected) {
    if (
      !implementing.some((module) =>
        [env, DEFAULT_ENVIRONMENT].includes(module.env),
      )
    ) {
      context.modulesToInstall.push({ ...selected, env });
    }
    return;
  }
  if (candidates.length === 0) {
    warning(unresolvedImportWarning(imp, context.git));
    context.unimplementedImportCount += 1;
    return;
  }
  const chosen = await chooseImplementation(
    context.prompter,
    interfaceName,
    candidates,
  );
  const loaderIdentifier = context.registry.getLoaderIdentifier(chosen.source);
  if (!loaderIdentifier) {
    warning(
      `${describeUnresolvedImport(imp)}: repository ${context.git} does not say where to get ${chosen.name}, its ${chosen.source.type} source is incomplete`,
    );
    context.unimplementedImportCount += 1;
    return;
  }
  context.modulesToInstall.push({
    loaderIdentifier: resolveInstallIdentifier(chosen.source, loaderIdentifier),
    source: chosen.source,
    moduleName: chosen.name,
    env,
  });
}

type UnresolvedByEnvironment = Map<string, UnresolvedImport[]>;

/**
 * The analyzed environments that keep an import of the base configuration
 * from being resolved, because they do not miss its interface. They inherit
 * the modules of the base configuration, so a module added there could
 * compete with the one they already use.
 */
function environmentsWithout(
  { interfacePackage }: UnresolvedImport,
  env: string,
  unresolved: UnresolvedByEnvironment,
): string[] {
  if (env !== DEFAULT_ENVIRONMENT) {
    return [];
  }
  return [...unresolved]
    .filter(
      ([, imports]) =>
        !imports.some((imp) => imp.interfacePackage === interfacePackage),
    )
    .map(([name]) => name);
}

/** The interfaces that some environment adds a module for. */
function interfacesToImplement(unresolved: UnresolvedByEnvironment): string[] {
  return [...unresolved].flatMap(([env, imports]) =>
    imports
      .filter((imp) => environmentsWithout(imp, env, unresolved).length === 0)
      .map((imp) => imp.interfacePackage),
  );
}

async function resolveEnvironment(
  context: InstallContext,
  env: string,
  unresolved: UnresolvedByEnvironment,
  loadOnce: () => Promise<Implementations>,
): Promise<void> {
  const unresolvedImports = unresolved.get(env) ?? [];
  if (unresolvedImports.length === 0) {
    return;
  }
  context.unresolvedImportCount += unresolvedImports.length;
  getProcessUi().message(
    "warn",
    `${pluralize(unresolvedImports.length, "unresolved import")} in ${env}:`,
    { details: unresolvedImports.map(describeUnresolvedImport) },
  );
  const implementations = await loadOnce();
  for (const imp of unresolvedImports) {
    const complete = environmentsWithout(imp, env, unresolved);
    if (complete.length > 0) {
      warning(
        `${describeUnresolvedImport(imp)}: missing in ${env} but not in ${complete.join(", ")}, so no module was added to the base configuration. Run '${INSTALL_COMMAND} --env ${env}' to add one for every environment`,
      );
      context.unimplementedImportCount += 1;
    } else {
      await selectImplementation(context, env, imp, implementations);
    }
  }
}

function groupByEnvironmentAndMode(
  modules: ModuleToInstall[],
): Map<string, ModuleToInstall[]> {
  const groups = new Map<string, ModuleToInstall[]>();
  modules.forEach((module) => {
    const key = [module.env, module.source.type].join(GROUP_KEY_SEPARATOR);
    groups.set(key, [...(groups.get(key) ?? []), module]);
  });
  return groups;
}

async function installSelectedModules(
  context: InstallContext,
): Promise<InstallOutcome> {
  const results: AddCommandResult[] = [];
  const groups = groupByEnvironmentAndMode(context.modulesToInstall);
  for (const modules of groups.values()) {
    const [{ env, source }] = modules;
    results.push(
      await addModules(
        modules.map((module) => module.loaderIdentifier),
        {
          mode: source.type === FOLDER_SOURCE_TYPE ? FOLDER_MODE : source.type,
          project: context.options.project,
          env,
          declaredSources: new Map(
            modules.map((module) => [module.loaderIdentifier, module.source]),
          ),
        },
        context.locks,
      ),
    );
  }
  return {
    added: results.reduce((sum, result) => sum + result.added.length, 0),
    failed: results.reduce((sum, result) => sum + result.failed.length, 0),
  };
}

function installHeadline(
  context: InstallContext,
  outcome: InstallOutcome,
): string {
  if (context.unresolvedImportCount === 0) {
    return "All interfaces are implemented";
  }
  const parts = [
    `${pluralize(outcome.added, "module")} added to ${TS_CONFIG_FILE}`,
    outcome.failed > 0 ? `${outcome.failed} failed` : "",
    context.unimplementedImportCount > 0
      ? `${pluralize(context.unimplementedImportCount, "import")} still unresolved`
      : "",
  ];
  return parts.filter((part) => part !== "").join(", ");
}

function installNextSteps(
  context: InstallContext,
  outcome: InstallOutcome,
): NextStep[] {
  if (outcome.added === 0) {
    return [];
  }
  return [
    {
      command: scopedCommand(DEV_COMMAND, context.options),
      description: DEV_DESCRIPTION,
    },
  ];
}

export async function installModules(options: InstallOptions): Promise<void> {
  assertRunningCoreMatchesProject(options.project, options.fix);
  const startedAt = Date.now();
  const { config: baseConfig, environment } = await resolveProjectContext(
    options.project,
    options.env,
  );
  const context = await createInstallContext(options);
  const environments = environmentsToAnalyze(options, baseConfig, environment);
  const unresolved: UnresolvedByEnvironment = new Map();
  for (const env of environments) {
    unresolved.set(env, await analyzeEnvironment(context, env));
  }
  let implementations: Promise<Implementations> | undefined;
  const loadOnce = () =>
    (implementations ??= loadImplementations(
      context.git,
      context.gitManifest,
      interfacesToImplement(unresolved),
    ));
  for (const env of environments) {
    await resolveEnvironment(context, env, unresolved, loadOnce);
  }
  const outcome = await installSelectedModules(context);
  reportRecordedLocks(context.locks);
  const rangeFailure = await checkInterfaceVersions({
    ...options,
    environments,
    command: INSTALL_COMMAND,
    installCommands:
      environments.length > 1 &&
      (context.installs.size > 1 || outcome.added > 0),
  });
  getProcessUi().summary({
    headline: installHeadline(context, outcome),
    durationMs: Date.now() - startedAt,
    nextSteps: rangeFailure ? [] : installNextSteps(context, outcome),
  });
  if (rangeFailure) {
    throw rangeFailure;
  }
}
