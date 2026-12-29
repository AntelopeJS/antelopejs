import type { AntelopeLogging } from "@antelopejs/interface-core/config";

import type { ExpandedModuleConfig, LoadedConfig } from "../config";
import type { DownloaderRegistry } from "../downloaders";
import type { NodeFileSystem } from "../filesystem";
import type {
  ModuleCache,
  ModuleConfig,
  ModuleLockMode,
  ModuleLockStore,
  ModuleManager,
  ModuleManifest,
} from "../modules";
import type { RuntimePolicy } from "./runtime-policy";
import type { ShutdownManager } from "./shutdown/index";

export interface ModuleOverrideRef {
  module?: string;
  id?: string;
}

export type ModuleOverrideMap = Map<string, ModuleOverrideRef[]>;

export interface ModuleManifestEntry {
  manifest: ModuleManifest;
  config: ModuleConfig;
}

export interface BuildOptions {
  verbose?: string[];
  /**
   * Install every package module from its lock in `antelope-lock/`, and fail
   * when one has none, instead of resolving and recording its dependencies.
   */
  frozenModules?: boolean;
}

export interface NormalizedLoadedConfig extends LoadedConfig {
  cacheFolder: string;
  projectFolder: string;
  modules: Record<string, ExpandedModuleConfig>;
  /** How package modules use the project's module locks; `record` by default. */
  moduleLocks?: ModuleLockMode;
}

export interface ProjectRuntimeConfig {
  fs: NodeFileSystem;
  normalizedConfig: NormalizedLoadedConfig;
  /** What the configuration sets without effect, to log once logging is set up. */
  warnings: string[];
}

export interface LoaderConfig {
  cacheFolder: string;
  projectFolder: string;
  /**
   * How package modules use the project's module locks; `record` by default.
   * A started project uses `replay`: it never writes the project's locks.
   */
  moduleLocks?: ModuleLockMode;
  /**
   * Whether loading a local module runs its install commands; `true` by
   * default. A check after the install that already ran them turns it off.
   */
  installCommands?: boolean;
}

export interface LoaderContext {
  fs: NodeFileSystem;
  cache: ModuleCache;
  registry: DownloaderRegistry;
  projectFolder: string;
  /** The module locks the registry records into, reported once modules load. */
  locks?: ModuleLockStore;
}

/**
 * Supplies a loader context on demand.
 *
 * Building a context creates the module cache directory on disk, so launch
 * modes that never resolve modules must not trigger it merely by starting.
 */
export type LoaderContextProvider = () => Promise<LoaderContext>;

/**
 * Everything the shared launch sequence needs that differs between launching
 * from live configuration and launching from a build artifact.
 */
export interface PreparedProject {
  fs: NodeFileSystem;
  dev: boolean;
  logging?: AntelopeLogging;
  loadContext: LoaderContextProvider;
  /** Checks the project before its modules load. */
  verify: () => Promise<void>;
  /**
   * Starts to look for module updates once the modules run, so that the
   * lookups take no processor time from their start, and does not wait for the
   * answers; aborting `stopping` cancels the lookups.
   */
  startUpdateCheck?: (stopping: AbortSignal) => Promise<void>;
  createEntries: () => Promise<ModuleManifestEntry[]>;
  /** Folder for instance copies of module packages loaded more than once. */
  instanceRoot?: string;
  /** The fix an unresolved interface error advises, when the CLI one does not apply. */
  unresolvedInterfacesFix?: string;
  /** The fix a missing package error advises, when the CLI one does not apply. */
  missingPackageFix?: string;
  /**
   * The hash of each file a change of which restarts a watched project, as
   * the launch read it: `undefined` for a file that was absent. Empty
   * unless the project launches from its configuration.
   */
  readHashes: ReadonlyMap<string, string | undefined>;
  /**
   * Filled, when the project is watched, with the signature of each local
   * module's watch folders, by module name, as the launch hashes them before
   * the module loads.
   */
  moduleSignatures: Map<string, string>;
}

/** What the watcher follows of a module: its folder, under its name. */
export type WatchedModule = Pick<ModuleManifest, "folder" | "name" | "source">;

/** A project prepared from its configuration, which a failed launch can still watch. */
export interface ConfiguredProject extends PreparedProject {
  cacheFolder: string;
  /** The modules the launch loaded, or the local ones the configuration declares when it loaded none. */
  listWatchedModules: () => Promise<WatchedModule[]>;
}

export type ProjectPreparer = (
  projectFolder: string,
  env: string,
) => Promise<PreparedProject>;

export interface StartedProject {
  manager: ModuleManager;
  dev: boolean;
  loadContext: LoaderContextProvider;
  fs: NodeFileSystem;
  shutdownManager: ShutdownManager;
  policy: RuntimePolicy;
  /**
   * The hash of each file a change of which restarts a watched project, as
   * the launch read it: `undefined` for a file that was absent. Empty
   * unless the project launches from its configuration.
   */
  readHashes: ReadonlyMap<string, string | undefined>;
  /**
   * The signature of each local module's watch folders, by module name, as
   * the launch hashed them before the module loaded. Empty unless the
   * project is watched.
   */
  moduleSignatures: ReadonlyMap<string, string>;
}
