import type {
  ModuleSource,
  ModuleSourceLocal,
} from "@antelopejs/interface-core/config";
import { Logging } from "@antelopejs/interface-core/logging";

import type { ExpandedModuleConfig } from "../config";
import { NodeFileSystem } from "../filesystem";
import type { ModuleManager } from "../modules";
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
  registerCoreInterfaces,
  registerCoreModuleInterface,
} from "./core-module-interface";
import { toModuleConfig } from "./module-config";
import { throwModuleLoadFailure } from "./module-load-failure";
import type {
  LoaderConfig,
  LoaderContext,
  ModuleManifestEntry,
  NormalizedLoadedConfig,
} from "./runtime-types";

const Logger = new Logging.Channel("loader");

export async function createLoaderContext(
  config: LoaderConfig,
  fs: NodeFileSystem = new NodeFileSystem(),
): Promise<LoaderContext> {
  const {
    DownloaderRegistry,
    registerGitDownloader,
    registerLocalDownloader,
    registerLocalFolderDownloader,
    registerPackageDownloader,
  } = await import("../downloaders");
  const cache = new ModuleCache(config.cacheFolder, fs);
  await cache.load();

  const locks = new ModuleLockStore(config.projectFolder, fs);
  const registry = new DownloaderRegistry();
  const { installCommands } = config;
  registerLocalDownloader(registry, { fs, installCommands });
  registerLocalFolderDownloader(registry, { fs, installCommands });
  registerPackageDownloader(registry, {
    fs,
    project: config.projectFolder,
    lock: { store: locks, mode: config.moduleLocks ?? "record" },
  });
  registerGitDownloader(registry, { fs });

  return {
    fs,
    cache,
    registry,
    projectFolder: config.projectFolder,
    locks,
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

/**
 * Registers the core interfaces on `manager` and loads the entries of the
 * project without adding them to it.
 */
export async function createModuleEntriesForManager(
  manager: ModuleManager,
  config: NormalizedLoadedConfig,
  loaderContext: LoaderContext,
): Promise<ModuleManifestEntry[]> {
  await registerCoreInterfaces(manager);
  return buildModuleConfigs(config, loaderContext);
}

export async function loadModuleEntriesForManager(
  manager: ModuleManager,
  config: NormalizedLoadedConfig,
): Promise<void> {
  const loaderContext = await createLoaderContext(config);
  registerCoreModuleInterface(manager, async () => loaderContext);
  const entries = await createModuleEntriesForManager(
    manager,
    config,
    loaderContext,
  );
  manager.addModules(entries);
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
