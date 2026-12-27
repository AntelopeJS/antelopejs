import type {
  AntelopeConfig,
  ModuleSource,
  ModuleSourceLocal,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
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
import {
  findUnresolvedInterfaces,
  type InterfaceConsumer,
  type InterfaceProvider,
} from "../../../../core/resolution";
import { displayNonDefaultGitWarning, resolveGit } from "../../../common";
import {
  loadInterfaceFromGit,
  loadManifestFromGit,
  type GitManifest,
  type ModuleInterfaceInfo,
} from "../../../git-operations";
import { requireCatalogMember } from "../../../catalog-manifest";
import { scopedCommand } from "../../shared/next-steps";
import { resolveProjectContext } from "../../shared/project-command";
import { addModules, type AddCommandResult } from "./add-action";
import { ownVersion } from "./own-version";
import { assertRunningCoreMatchesProject } from "./fix-core-guard";
import { checkInterfaceVersions } from "./interface-check";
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

interface MissingPackage {
  moduleId: string;
  packageName: string;
}

interface ConfigAnalyze {
  unresolvedImports: UnresolvedImport[];
  missingPackages: MissingPackage[];
}

/**
 * Whether a folder Node searches from the real path of `fromFolder` holds the
 * package's `package.json`. A package counts as installed without a JavaScript
 * entry `require` can load, as a types-only or `bin`-only package has none.
 * The search paths are those of `<package>/package.json`, which Node gives
 * for a package named like a builtin too.
 */
function isPackageInstalled(packageName: string, fromFolder: string): boolean {
  const searchPaths = createRequire(
    path.join(realpathSync(fromFolder), "__antelope_resolver__.js"),
  ).resolve.paths(`${packageName}/package.json`);
  return (searchPaths ?? []).some((folder) =>
    existsSync(path.join(folder, packageName, "package.json")),
  );
}

/**
 * Lists the required dependencies no provider implements, no module of the
 * project is, and no folder Node searches from the consumer's folder holds.
 * The interface analysis cannot tell whether such a package is an interface.
 */
function findMissingPackages(
  providers: InterfaceProvider[],
  consumers: InterfaceConsumer[],
): MissingPackage[] {
  const supplied = new Set(
    providers.flatMap((provider) => [
      ...(provider.name ? [provider.name] : []),
      ...provider.implements,
    ]),
  );
  return consumers.flatMap((consumer) =>
    Object.keys(consumer.dependencies)
      .filter(
        (packageName) =>
          !supplied.has(packageName) &&
          !isPackageInstalled(packageName, consumer.folder),
      )
      .map((packageName) => ({ moduleId: consumer.id, packageName })),
  );
}

function missingPackagesError(
  env: string,
  missing: MissingPackage[],
): CliError {
  const modules = [...new Set(missing.map((entry) => entry.moduleId))];
  return new CliError({
    title: `Could not analyze environment ${env}`,
    reason: missing
      .map(
        ({ moduleId, packageName }) =>
          `${moduleId} requires ${packageName}, which is not installed`,
      )
      .join("; "),
    fixes: [
      `Install the dependencies of ${modules.join(", ")}, then run '${INSTALL_COMMAND}' again.`,
    ],
  });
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
  mode: string;
  moduleName: string;
  imports: string[];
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

interface InstallContext {
  options: InstallOptions;
  prompter: Prompter;
  git: string;
  gitManifest: GitManifest;
  fs: NodeFileSystem;
  loader: ConfigLoader;
  registry: DownloaderRegistry;
  cache: ModuleCache;
  locks: ModuleLockStore;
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
  baseConfig: AntelopeConfig,
): Promise<InstallContext> {
  const git = await resolveGit(options);
  displayNonDefaultGitWarning(git);
  const gitManifest = await loadManifestFromGit(git);
  const fs = new NodeFileSystem();
  const cache = await openModuleCache(options.project, baseConfig);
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
    cache,
    locks,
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
  if (options.env) {
    return [environment];
  }
  return baseConfig.environments
    ? Object.keys(baseConfig.environments)
    : [DEFAULT_ENVIRONMENT];
}

async function analyzeEnvironment(
  context: InstallContext,
  env: string,
): Promise<UnresolvedImport[]> {
  const { options, cache, registry, fs } = context;
  const config = await context.loader.load(options.project, env);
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

async function findImplementations(
  context: InstallContext,
  interfaceName: string,
): Promise<ModuleInterfaceInfo[]> {
  const interfaces = requireCatalogMember(
    context.gitManifest,
    "interfaces",
    context.git,
  );
  const interfaceDirName = Object.hasOwn(interfaces, interfaceName)
    ? interfaces[interfaceName]
    : undefined;
  if (!interfaceDirName) {
    return [];
  }
  const interfaceInfo = await loadInterfaceFromGit(
    context.git,
    interfaceDirName,
  );
  return interfaceInfo?.manifest.modules ?? [];
}

async function selectImplementation(
  context: InstallContext,
  env: string,
  imp: UnresolvedImport,
): Promise<void> {
  const interfaceName = imp.interfacePackage;
  const candidates = await findImplementations(context, interfaceName);
  const names = candidates.map((candidate) => candidate.name);
  const selected = context.modulesToInstall.find((module) =>
    names.includes(module.moduleName),
  );
  if (selected) {
    selected.imports.push(interfaceName);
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
    return;
  }
  context.modulesToInstall.push({
    loaderIdentifier: resolveInstallIdentifier(chosen.source, loaderIdentifier),
    mode: chosen.source.type,
    moduleName: chosen.name,
    imports: [interfaceName],
    env,
  });
}

async function resolveEnvironment(
  context: InstallContext,
  env: string,
): Promise<void> {
  const unresolvedImports = await analyzeEnvironment(context, env);
  if (unresolvedImports.length === 0) {
    return;
  }
  context.unresolvedImportCount += unresolvedImports.length;
  getProcessUi().message(
    "warn",
    `${pluralize(unresolvedImports.length, "unresolved import")} in ${env}:`,
    { details: unresolvedImports.map(describeUnresolvedImport) },
  );
  for (const imp of unresolvedImports) {
    await selectImplementation(context, env, imp);
  }
}

function groupByEnvironmentAndMode(
  modules: ModuleToInstall[],
): Map<string, ModuleToInstall[]> {
  const groups = new Map<string, ModuleToInstall[]>();
  modules.forEach((module) => {
    const key = [module.env, module.mode].join(GROUP_KEY_SEPARATOR);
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
    const [{ env, mode }] = modules;
    results.push(
      await addModules(
        modules.map((module) => module.loaderIdentifier),
        { mode, project: context.options.project, env },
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
  const context = await createInstallContext(options, baseConfig);
  const environments = environmentsToAnalyze(options, baseConfig, environment);
  for (const env of environments) {
    await resolveEnvironment(context, env);
  }
  const outcome = await installSelectedModules(context);
  reportRecordedLocks(context.locks);
  const rangeFailure = await checkInterfaceVersions({
    ...options,
    environments,
    config: baseConfig,
    command: INSTALL_COMMAND,
    installCommands: environments.length > 1,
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
