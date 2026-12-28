import type {
  AntelopeConfig,
  ModuleSource,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import path from "node:path";
import { valid } from "semver";

import { ConfigLoader, TS_CONFIG_FILE } from "../../../../core/config";
import {
  DownloaderRegistry,
  registerGitDownloader,
  registerLocalDownloader,
  registerLocalFolderDownloader,
  registerPackageDownloader,
} from "../../../../core/downloaders";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  ModuleCache,
  ModuleLockStore,
  type ModuleLockChange,
  type ModuleLockKey,
  type ModuleLockMode,
  type ModuleLockRequirement,
} from "../../../../core/modules";
import {
  ExecuteCMD,
  getProcessPalette,
  getProcessUi,
  runTask,
} from "../../../../core/output";
import { assertConfigWritable } from "../../../common";
import { listKnownEnvironments } from "../../shared/project-command";

const PACKAGE_SOURCE_TYPE = "package";
const DEFAULT_CACHE_FOLDER = ".antelope/cache";
const KEPT_LOCKS_MESSAGE = `Kept every module lock: ${TS_CONFIG_FILE} is not a plain object and declares no environments, so an environment it does not name may use them`;

/** A package module whose lock `modules update` resolves again. */
export interface LockedModule {
  id: string;
  source: ModuleSourcePackage;
}

function isPackageSource(
  source: ModuleSource | undefined,
): source is ModuleSourcePackage {
  return source?.type === PACKAGE_SOURCE_TYPE;
}

/**
 * The downloaders a modules command loads the modules of `project` with.
 * Package modules use the module locks in `locks` in `mode`.
 */
export function createModuleRegistry(
  project: string,
  locks: ModuleLockStore,
  mode: ModuleLockMode,
  fs: NodeFileSystem = new NodeFileSystem(),
): DownloaderRegistry {
  const registry = new DownloaderRegistry();
  registerLocalDownloader(registry, { fs, exec: ExecuteCMD });
  registerLocalFolderDownloader(registry, { fs });
  registerPackageDownloader(registry, {
    fs,
    exec: ExecuteCMD,
    project,
    lock: { store: locks, mode },
  });
  registerGitDownloader(registry, { fs, exec: ExecuteCMD });
  return registry;
}

type CacheConfig = Pick<AntelopeConfig, "name" | "cacheFolder">;

/** The module cache folder of the environment that `config` was loaded for. */
export function moduleCachePath(project: string, config: CacheConfig): string {
  return path.resolve(project, config.cacheFolder ?? DEFAULT_CACHE_FOLDER);
}

/** The module cache of the environment that `config` was loaded for, loaded. */
export async function openModuleCache(
  project: string,
  config: CacheConfig,
): Promise<ModuleCache> {
  const cache = new ModuleCache(moduleCachePath(project, config));
  await cache.load();
  return cache;
}

async function environmentRequirements(
  loader: ConfigLoader,
  project: string,
  env: string,
): Promise<ModuleLockRequirement[]> {
  const loaded = await loader.load(project, env);
  return Object.values(loaded.modules).flatMap(({ source }) =>
    isPackageSource(source)
      ? [{ package: source.package, spec: source.version }]
      : [],
  );
}

/**
 * Whether `config` names every environment that may load other modules. A
 * file that exports a function takes any environment name when it declares no
 * `environments`; it is also a file the commands cannot write.
 */
async function namesEveryEnvironment(
  project: string,
  config: AntelopeConfig,
): Promise<boolean> {
  if (config.environments) {
    return true;
  }
  return assertConfigWritable(project, config).then(
    () => true,
    () => false,
  );
}

/**
 * Removes the module locks that no environment of the project uses any
 * more, and prints one line per removed lock. Keeps them all when the
 * configuration does not name its environments.
 */
export async function pruneModuleLocks(
  project: string,
  config: AntelopeConfig,
): Promise<ModuleLockKey[]> {
  if (!(await namesEveryEnvironment(project, config))) {
    getProcessUi().message("info", KEPT_LOCKS_MESSAGE);
    return [];
  }
  const loader = new ConfigLoader(new NodeFileSystem());
  const requirements = await Promise.all(
    listKnownEnvironments(config).map((env) =>
      environmentRequirements(loader, project, env),
    ),
  );
  const removed = await new ModuleLockStore(project).prune(requirements.flat());
  removed.forEach((key) =>
    getProcessUi().message(
      "success",
      `Removed ${ModuleLockStore.relativePath(key)}: no environment uses it`,
    ),
  );
  return removed;
}

interface RefreshedLock {
  key: ModuleLockKey;
  /** `kept`: another live run uses the folder, so it was kept, not resolved again. */
  change: ModuleLockChange | "missing" | "kept";
}

/** Whether `modules update` wrote a new or different lock for the module. */
export function isChangedLock(refreshed: RefreshedLock): boolean {
  return refreshed.change === "added" || refreshed.change === "changed";
}

async function recordedContents(
  store: ModuleLockStore,
  pkg: string,
): Promise<Map<string, string>> {
  const versions = await store.versions(pkg);
  const records = await Promise.all(
    versions.map((version) => store.read({ package: pkg, version })),
  );
  const contents = new Map<string, string>();
  records.forEach((record) => {
    if (record) {
      contents.set(record.version, record.content);
    }
  });
  return contents;
}

function describeChange(
  previous: string | undefined,
  current: string | undefined,
): RefreshedLock["change"] {
  if (current === undefined) {
    return "missing";
  }
  if (previous === undefined) {
    return "added";
  }
  return previous === current ? "unchanged" : "changed";
}

/** What `modules update` resolves the locks of the modules with. */
interface RefreshContext {
  project: string;
  cache: ModuleCache;
  registry: DownloaderRegistry;
  store: ModuleLockStore;
}

async function refreshModuleLock(
  context: RefreshContext,
  module: LockedModule,
): Promise<RefreshedLock> {
  const { store } = context;
  const before = await recordedContents(store, module.source.package);
  const [manifest] = await context.registry.load(
    context.project,
    context.cache,
    { ...module.source, id: module.id },
  );
  const version = manifest.manifest.version ?? module.source.version;
  const key = {
    package: module.source.package,
    version: valid(version) ?? version,
  };
  const entry = `${key.package}@${key.version}`;
  if (context.cache.wasKeptInUse(entry)) {
    return { key, change: "kept" };
  }
  const after = await store.read(key);
  return {
    key,
    change: describeChange(before.get(key.version), after?.content),
  };
}

function reportRefreshedLock({ key, change }: RefreshedLock): void {
  if (change === "unchanged") {
    return;
  }
  const ui = getProcessUi();
  const lock = getProcessPalette().bold(ModuleLockStore.relativePath(key));
  if (change === "kept") {
    ui.message(
      "warn",
      `${key.package}@${key.version} is in use by another run: kept its folder, dependencies not resolved again`,
    );
    return;
  }
  if (change === "missing") {
    ui.message(
      "warn",
      `No lockfile to record for ${key.package}@${key.version}`,
    );
    return;
  }
  ui.message("success", `${lock} ${change}`);
}

/**
 * Downloads `modules` again, resolves their dependencies from the registry
 * without their recorded locks, and records the lockfiles they get.
 * @param context Where to download and record; the project's own by default
 */
export async function refreshModuleLocks(
  project: string,
  config: CacheConfig,
  modules: LockedModule[],
  context?: RefreshContext,
): Promise<RefreshedLock[]> {
  if (modules.length === 0) {
    return [];
  }
  const refreshContext = context ?? {
    project,
    store: new ModuleLockStore(project),
    cache: await openModuleCache(project, config),
    registry: createModuleRegistry(
      project,
      new ModuleLockStore(project),
      "refresh",
    ),
  };
  const refreshed = await runTask(
    "Resolving module dependencies",
    () =>
      Promise.all(
        modules.map((module) => refreshModuleLock(refreshContext, module)),
      ),
    { done: "Resolved module dependencies" },
  );
  refreshed.forEach(reportRefreshedLock);
  return refreshed;
}
