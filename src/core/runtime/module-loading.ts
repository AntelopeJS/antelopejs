import type {
  ModuleSource,
  ModuleSourceLocal,
} from "@antelopejs/interface-core/config";
import { Logging } from "@antelopejs/interface-core/logging";

import type { ExpandedModuleConfig } from "../config";
import { NodeFileSystem } from "../filesystem";
import type { ManagedModule, ModuleConfig, ModuleManager } from "../modules";
import {
  MissingModuleLockError,
  ModuleCache,
  ModuleLockStore,
  ModuleManifest,
  reportRecordedLocks,
  unpackErrors,
} from "../modules";
import { pluralize, runTask } from "../output";
import {
  registerCoreInterfaces as registerInterfaces,
  registerCoreModuleInterface as registerModuleInterface,
} from "./core-module-interface";
import {
  activateLoadedModules as activateModules,
  ensureGraphIsValid as validateGraph,
  ensureNoRangeConflicts as throwRangeConflicts,
  findEntryRangeConflicts as findEntryConflicts,
  planInterfacePackages as planPackages,
} from "./module-interfaces";
import { throwModuleLoadFailure } from "./module-load-failure";
import { reloadWatchedModule as reloadModule } from "./module-reloading";
import type {
  LoaderConfig,
  LoaderContext,
  LoaderContextProvider,
  ModuleManifestEntry,
  ModuleOverrideMap,
  NormalizedLoadedConfig,
} from "./runtime-types";
import type { InterfaceRangeConflict } from "../output";
import type { UnresolvedInterface } from "../resolution";

const Logger = new Logging.Channel("loader");

export async function createLoaderContext(
  config: LoaderConfig,
  fs: NodeFileSystem = new NodeFileSystem(),
): Promise<LoaderContext> {
  const [{ DownloaderRegistry }, git, local, localFolder, packageDownloader] =
    await Promise.all([
      import("../downloaders").then((entry) => entry.registryModule),
      import("../downloaders").then((entry) => entry.gitModule),
      import("../downloaders").then((entry) => entry.localModule),
      import("../downloaders").then((entry) => entry.localFolderModule),
      import("../downloaders").then((entry) => entry.packageModule),
    ]);
  const cache = new ModuleCache(config.cacheFolder, fs);
  await cache.load();

  const locks = new ModuleLockStore(config.projectFolder, fs);
  const registry = new DownloaderRegistry();
  const { installCommands } = config;
  local.registerLocalDownloader(registry, { fs, installCommands });
  localFolder.registerLocalFolderDownloader(registry, { fs, installCommands });
  packageDownloader.registerPackageDownloader(registry, {
    fs,
    lock: { store: locks, mode: config.moduleLocks ?? "record" },
  });
  git.registerGitDownloader(registry, { fs });

  return {
    fs,
    cache,
    registry,
    projectFolder: config.projectFolder,
    locks,
  };
}

export async function activateLoadedModules(
  manager: ModuleManager,
  created: ManagedModule[],
  autostart: boolean,
): Promise<void> {
  return activateModules(manager, created, autostart);
}

export function registerCoreModuleInterface(
  manager: ModuleManager,
  loadContext: LoaderContextProvider,
  onModulesRead?: (manifests: ModuleManifest[]) => Promise<void>,
): void {
  return registerModuleInterface(manager, loadContext, onModulesRead);
}

export async function registerCoreInterfaces(
  manager: ModuleManager,
): Promise<ModuleManifest> {
  return registerInterfaces(manager);
}

export function buildModuleOverrides(
  importOverrides?: ExpandedModuleConfig["importOverrides"],
): ModuleOverrideMap {
  const overrides: ModuleOverrideMap = new Map();
  if (!importOverrides) {
    return overrides;
  }

  importOverrides.forEach((override) => {
    const existing = overrides.get(override.interface) ?? [];
    existing.push({ module: override.source, id: override.id });
    overrides.set(override.interface, existing);
  });

  return overrides;
}

export function toModuleConfig(
  moduleConfig: ExpandedModuleConfig,
): ModuleConfig {
  return {
    config: moduleConfig.config,
    disabledExports: new Set<string>(moduleConfig.disabledExports ?? []),
    importOverrides: buildModuleOverrides(moduleConfig.importOverrides),
    exportPriority: new Map(Object.entries(moduleConfig.exportPriority ?? {})),
    optional: moduleConfig.optional,
  };
}

function buildManifestEntries(
  manifests: ModuleManifest[],
  moduleConfig: ExpandedModuleConfig,
): ModuleManifestEntry[] {
  const config = toModuleConfig(moduleConfig);

  return manifests.map((manifest) => ({ manifest, config: { ...config } }));
}

async function loadModuleEntry(
  id: string,
  moduleConfig: ExpandedModuleConfig,
  context: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  const source = { ...moduleConfig.source, id };
  Logger.Debug(`Loading module ${id}`);
  Logger.Trace(`Starting LoadModule for ${id}`);
  const manifests = await context.registry.load(
    context.projectFolder,
    context.cache,
    source,
  );
  Logger.Trace(`Module manifest loaded for ${id}`);
  return buildManifestEntries(manifests, moduleConfig);
}

async function loadModuleEntries(
  modules: Record<string, ExpandedModuleConfig>,
  context: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  const declared = Object.entries(modules);
  const results = await Promise.allSettled(
    declared.map(([id, moduleConfig]) =>
      loadModuleEntry(id, moduleConfig, context),
    ),
  );
  const failures: unknown[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") return;
    const [id, moduleConfig] = declared[index];
    if (
      moduleConfig.optional &&
      !(result.reason instanceof MissingModuleLockError)
    ) {
      Logger.Error(
        `Optional module ${id} could not be loaded; starting without it`,
        result.reason,
      );
      return;
    }
    failures.push(result.reason);
  });
  if (failures.length > 0) {
    throwModuleLoadFailure(failures, results.length);
  }
  return results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
}

function validateModuleNameCollisions(entries: ModuleManifestEntry[]): void {
  const seenNames = new Set<string>();
  entries.forEach((entry) => {
    if (seenNames.has(entry.manifest.name)) {
      Logger.Error(
        `Detected module id collision (name in package.json): ${entry.manifest.name}`,
      );
      return;
    }
    seenNames.add(entry.manifest.name);
  });
}

export async function buildModuleConfigs(
  config: NormalizedLoadedConfig,
  loaderContext: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  const moduleCount = Object.keys(config.modules).length;
  const modules = await runTask(
    "Loading modules",
    () => loadModuleEntries(config.modules, loaderContext),
    { done: `Loaded ${pluralize(moduleCount, "module")}` },
  ).finally(() => {
    if (loaderContext.locks) {
      reportRecordedLocks(loaderContext.locks);
    }
  });
  validateModuleNameCollisions(modules);
  return modules;
}

export function getWatchDirs(source: ModuleSource): string[] {
  if (source.type !== "local") {
    return [""];
  }

  const localSource: ModuleSource & Pick<ModuleSourceLocal, "watchDir"> =
    source;
  if (Array.isArray(localSource.watchDir)) {
    return localSource.watchDir;
  }

  return localSource.watchDir ? [localSource.watchDir] : [""];
}

export async function reloadWatchedModule(
  manager: ModuleManager,
  moduleId: string,
  loaderContext: LoaderContext,
): Promise<void> {
  return reloadModule(manager, moduleId, loaderContext);
}

/**
 * Registers the core interfaces on `manager` and loads the entries of the
 * project without adding them to it.
 */
export async function createModuleEntriesForManager(
  manager: ModuleManager,
  config: NormalizedLoadedConfig,
  runtimeInterface: boolean,
  loaderContext?: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  const resolvedLoaderContext =
    loaderContext ?? (await createLoaderContext(config));
  if (runtimeInterface) {
    registerCoreModuleInterface(manager, async () => resolvedLoaderContext);
  }

  await registerCoreInterfaces(manager);
  return buildModuleConfigs(config, resolvedLoaderContext);
}

export async function loadModuleEntriesForManager(
  manager: ModuleManager,
  config: NormalizedLoadedConfig,
  runtimeInterface: boolean,
  loaderContext?: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  const entries = await createModuleEntriesForManager(
    manager,
    config,
    runtimeInterface,
    loaderContext,
  );
  manager.addModules(entries);
  return entries;
}

export async function constructModules(manager: ModuleManager): Promise<void> {
  Logger.Trace(`Constructing modules`);
  await runTask("Constructing modules", () => manager.constructAll(), {
    done: "Constructed modules",
    failed: "Failed to construct modules",
  });
}

/**
 * Starts every module, then runs `alsoStart`, so "Started modules" prints
 * once what `alsoStart` starts runs too.
 */
export async function startModules(
  manager: ModuleManager,
  alsoStart?: () => Promise<void>,
): Promise<void> {
  Logger.Trace(`Starting modules`);
  const start = async () => {
    await manager.startAll();
    await alsoStart?.();
  };
  await runTask("Starting modules", start, {
    done: "Started modules",
    failed: "Failed to start modules",
  });
}

export async function constructAndStartModules(
  manager: ModuleManager,
): Promise<void> {
  await constructModules(manager);
  await startModules(manager);
}

export async function destroyModulesAfterFailure(
  manager: ModuleManager,
  cause: unknown,
): Promise<never> {
  try {
    await manager.destroyAll();
  } catch (cleanupError) {
    Logger.Error(
      "Failed to clean up modules after startup failure:",
      cleanupError,
    );
    throw new AggregateError(
      [...unpackErrors(cause), ...unpackErrors(cleanupError)],
      "Failed to start and clean up modules",
    );
  }
  throw cause;
}

export function ensureGraphIsValid(manager: ModuleManager): void {
  return validateGraph(manager);
}

export function ensureNoRangeConflicts(
  rangeConflicts: InterfaceRangeConflict[],
): void {
  return throwRangeConflicts(rangeConflicts);
}

export function findEntryRangeConflicts(
  manager: ModuleManager,
  entries: ModuleManifestEntry[],
  planRequired: (manager: ModuleManager) => void,
): Promise<InterfaceRangeConflict[]> {
  return findEntryConflicts(manager, entries, planRequired);
}

export function planInterfacePackages(
  manager: ModuleManager,
): UnresolvedInterface[] {
  return planPackages(manager);
}
