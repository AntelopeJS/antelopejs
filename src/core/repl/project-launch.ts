import { Logging } from "@antelopejs/interface-core/logging";

import type { BuildLaunchOptions, LaunchOptions } from "../../types";
import {
  consumeOwnConfigWrite,
  DEFAULT_ENV,
  getProjectEnvPath,
  LaunchEnvLoads,
  tryFindConfigPath,
} from "../config";
import type { ModuleManager } from "../modules";
import {
  claimProcess,
  type ConfiguredProject,
  createProjectWatcher,
  createShutdownManager,
  type FileChange,
  type ProjectPreparer,
  type ShutdownManager,
  type StartedProject,
  DEFAULT_RUNTIME_POLICY,
  getActiveShutdownManager,
  HotReload,
  LaunchInterruptedError,
  type LaunchStep,
  prepareFromArtifact,
  prepareFromConfig,
  prepareFromRefreshedArtifact,
  reloadHolds,
  reloadWatchedModule,
  runLaunchSequence,
  runLaunchSteps,
  type RuntimePolicy,
  scanLocalModules,
  setupProcessHandlers,
  tolerateInvalidatedModuleWork,
  type WatchedModule,
} from "../runtime";

const Logger = new Logging.Channel("loader");

const INTERACTIVE_PROMPT = "> ";
const SHUTDOWN_PRIORITY_RESOURCES = 20;
const SHUTDOWN_PRIORITY_CLEANUP = 10;
const RELEASE_QUIET_MS = 500;
const UNSUPPORTED_ARTIFACT_OPTIONS_WARNING =
  "Watch and interactive modes are only available when launching from configuration; ignoring them for this build artifact launch.";

/**
 * Lets a module fail to reload without taking the dev process down, until the
 * project shuts down: work its destroyed generations left pending may still
 * fail while the modules are torn down.
 */
function keepRunningThroughFailedReloads(
  shutdownManager: ShutdownManager,
): void {
  const withdraw = tolerateInvalidatedModuleWork();
  shutdownManager.register(async () => {
    withdraw();
  }, SHUTDOWN_PRIORITY_CLEANUP);
}

interface LaunchTarget {
  projectFolder: string;
  env: string;
  options: LaunchOptions;
}

/** A project to watch, whether its modules run or their launch failed. */
interface WatchedProject extends Pick<
  StartedProject,
  "fs" | "moduleSignatures" | "readHashes" | "shutdownManager"
> {
  cacheFolder: string;
  listModules: () => Promise<WatchedModule[]>;
  /** Takes in the changes of one module. */
  reload: (moduleId: string) => Promise<void>;
}

async function setupWatching(
  target: LaunchTarget,
  {
    cacheFolder,
    fs,
    listModules,
    moduleSignatures,
    readHashes,
    reload,
    shutdownManager,
  }: WatchedProject,
): Promise<void> {
  const { projectFolder } = target;
  const watcher = createProjectWatcher(projectFolder, cacheFolder);
  const loadedSignatures = new Map(moduleSignatures);
  const hotReload = new HotReload(
    async (moduleId) => {
      const signature = watcher.getModuleSignature(moduleId);
      if (loadedSignatures.get(moduleId) === signature) {
        return;
      }
      loadedSignatures.delete(moduleId);
      await reload(moduleId);
      loadedSignatures.set(moduleId, signature);
    },
    () => holding(),
  );
  let restartHeld = false;
  let releasing = 0;
  let lastChangeAt = 0;
  const holding = (): boolean => reloadHolds.held || releasing > 0;
  const restart = async (): Promise<void> => {
    lastChangeAt = Date.now();
    if (holding()) {
      restartHeld = true;
      return;
    }
    await restartProject(target);
  };
  const untilWatcherQuiet = async (): Promise<void> => {
    const releasedAt = Date.now();
    releasing += 1;
    try {
      for (
        let wait = RELEASE_QUIET_MS;
        wait > 0;
        wait =
          Math.max(releasedAt, lastChangeAt) + RELEASE_QUIET_MS - Date.now()
      ) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    } finally {
      releasing -= 1;
    }
  };
  const runHeldReloads = async (): Promise<void> => {
    await untilWatcherQuiet();
    if (shutdownManager.active || reloadHolds.held) {
      return;
    }
    if (restartHeld) {
      restartHeld = false;
      await restartProject(target);
      return;
    }
    await hotReload.settle();
  };
  let lastHeldRun: Promise<void> = Promise.resolve();
  const unwatchHolds = reloadHolds.watch(() => {
    const run = lastHeldRun.then(runHeldReloads);
    lastHeldRun = run.catch(() => undefined);
    return run;
  });

  shutdownManager.register(async () => {
    unwatchHolds();
    hotReload.clear();
    watcher.stopWatching();
  }, SHUTDOWN_PRIORITY_RESOURCES);
  keepRunningThroughFailedReloads(shutdownManager);

  watcher.startWatching();
  const scanned = await scanLocalModules(watcher, await listModules());

  const configPath = await tryFindConfigPath(projectFolder, fs);
  if (configPath) {
    watcher.watchFile(
      configPath,
      (_, change) => {
        void restartUnlessOwnWrite(configPath, change, restart);
      },
      { readHashes },
    );
    watcher.watchFile(
      getProjectEnvPath(projectFolder),
      () => {
        Logger.Info("Project .env changed, restarting project...");
        void restart();
      },
      { optional: true, readHashes },
    );
  }

  const moduleChanged = (id: string): void => {
    lastChangeAt = Date.now();
    hotReload.queue(id);
  };
  watcher.onModuleChanged(moduleChanged);
  watcher.startWatching();
  for (const id of scanned) {
    const signature = watcher.getModuleSignature(id);
    if (!loadedSignatures.has(id)) {
      loadedSignatures.set(id, signature);
    } else if (signature !== loadedSignatures.get(id)) {
      moduleChanged(id);
    }
  }
}

interface PostLaunch extends LaunchTarget {
  started: StartedProject;
}

function warnAboutUnsupportedOptions({ started, options }: PostLaunch): void {
  if (!started.dev && (options.watch || options.interactive)) {
    Logger.Warn(UNSUPPORTED_ARTIFACT_OPTIONS_WARNING);
  }
}

async function startWatching({
  started,
  ...target
}: PostLaunch): Promise<void> {
  if (!started.dev || !target.options.watch) {
    return;
  }
  const { manager } = started;
  const loaderContext = await started.loadContext();
  await setupWatching(target, {
    ...started,
    cacheFolder: loaderContext.cache.path,
    listModules: async () =>
      Array.from(manager.getLoadedModules(), ({ module }) => module.manifest),
    reload: (moduleId) => reloadWatchedModule(manager, moduleId, loaderContext),
  });
}

/**
 * Keeps dev running after a restart that failed, with no module loaded, and
 * launches the project again on an edit of its configuration, its `.env` or
 * one of its local modules. An edit saved while the launch failed counts.
 */
async function waitForRepair(
  failed: ConfiguredProject,
  target: LaunchTarget,
): Promise<void> {
  const shutdownManager = createShutdownManager(DEFAULT_RUNTIME_POLICY);
  setupProcessHandlers(shutdownManager);
  claimProcess(shutdownManager, DEFAULT_RUNTIME_POLICY);
  reloadHolds.dropUnwatched();
  await setupWatching(target, {
    ...failed,
    listModules: failed.listWatchedModules,
    reload: async (moduleId) => {
      if (shutdownManager.active) {
        return;
      }
      Logger.Info(`Module ${moduleId} changed, restarting project...`);
      await restartProject(target);
    },
    shutdownManager,
  });
}

async function startInteractiveSession({
  started,
  options,
}: PostLaunch): Promise<void> {
  if (!started.dev || !options.interactive) {
    return;
  }
  const { ReplSession } = await import("../repl-session");
  const repl = new ReplSession({ moduleManager: started.manager });
  started.shutdownManager.register(async () => {
    repl.close();
  }, SHUTDOWN_PRIORITY_RESOURCES);
  repl.start(INTERACTIVE_PROMPT);
}

const POST_LAUNCH_STEPS: readonly LaunchStep<PostLaunch>[] = [
  warnAboutUnsupportedOptions,
  startWatching,
  startInteractiveSession,
];

export async function startProject(
  prepare: ProjectPreparer,
  projectFolder: string,
  env: string,
  options: LaunchOptions,
  policy: RuntimePolicy = DEFAULT_RUNTIME_POLICY,
): Promise<StartedProject> {
  reloadHolds.dropUnwatched();
  const started = await runLaunchSequence(
    prepare,
    projectFolder,
    env,
    options,
    policy,
  );
  const postLaunch: PostLaunch = { started, projectFolder, env, options };
  try {
    await runLaunchSteps(
      POST_LAUNCH_STEPS,
      postLaunch,
      started.shutdownManager.stopping,
    );
    return started;
  } catch (error) {
    await started.shutdownManager.shutdown();
    throw error;
  }
}

/**
 * The project as its configuration files are now, or `undefined` when the
 * configuration does not load, logging why. The `.env` variables it read are
 * withdrawn.
 */
async function checkConfiguration(
  projectFolder: string,
  env: string,
): Promise<ConfiguredProject | undefined> {
  const envLoads = new LaunchEnvLoads();
  try {
    return await envLoads.record(() => prepareFromConfig(projectFolder, env));
  } catch (error) {
    Logger.Error(
      "The configuration does not load, so the project does not restart until an edit repairs it:",
      error,
    );
    return undefined;
  } finally {
    envLoads.withdraw();
  }
}

/**
 * Prepares a restart from the configuration files as they are once the
 * project has stopped, or from `checked` when an edit saved while it stopped
 * does not load. The watcher of the restarted project compares the files with
 * what `checked` read, so the edit that repairs them restarts it again.
 */
async function prepareRestart(
  checked: ConfiguredProject,
  projectFolder: string,
  env: string,
): Promise<ConfiguredProject> {
  try {
    return await prepareFromConfig(projectFolder, env);
  } catch (error) {
    Logger.Error(
      "The configuration saved during the restart does not load, so the project restarts with the one before it:",
      error,
    );
    return checked;
  }
}

let isRestarting = false;
let hasNewerChange = false;

/**
 * Shuts the running project down and launches it again, once its
 * configuration loads: a mistake in an edit leaves the project as it is, and
 * the next edit restarts it. A restart that a shutdown interrupts ends there:
 * the project is stopping.
 *
 * @returns the project as the launch read it, when the launch failed.
 */
async function relaunch(
  running: ShutdownManager | undefined,
  { projectFolder, env, options }: LaunchTarget,
): Promise<ConfiguredProject | undefined> {
  let checked: ConfiguredProject | undefined;
  do {
    hasNewerChange = false;
    checked = await checkConfiguration(projectFolder, env);
  } while (!checked && hasNewerChange);
  if (!checked || running?.active) {
    return undefined;
  }
  await running?.shutdown();
  let prepared = checked;
  const prepare: ProjectPreparer = async () => {
    prepared = await prepareRestart(prepared, projectFolder, env);
    return prepared;
  };
  try {
    await startProject(prepare, projectFolder, env, options);
    return undefined;
  } catch (error) {
    if (error instanceof LaunchInterruptedError) {
      return undefined;
    }
    Logger.Error(
      "The project did not start after this edit, and waits for the next one:",
      error,
    );
    return prepared;
  }
}

/**
 * Restarts the project for an edit, and waits for the next edit when the
 * launch fails. Work the destroyed generations left pending stays tolerated
 * throughout, since the shutdown withdraws the previous launch's tolerance
 * before the new launch, or the wait, adds its own. A change seen while the
 * project is already shutting down leaves nothing to restart.
 */
async function restartProject(target: LaunchTarget): Promise<void> {
  if (isRestarting) {
    hasNewerChange = true;
    return;
  }
  const running = getActiveShutdownManager();
  if (running?.active) return;
  isRestarting = true;
  const withdraw = tolerateInvalidatedModuleWork();

  try {
    const failed = await relaunch(running, target).finally(() => {
      isRestarting = false;
    });
    if (failed) {
      await waitForRepair(failed, target);
    }
  } finally {
    withdraw();
  }
}

export async function launch(
  projectFolder: string = ".",
  env: string = DEFAULT_ENV,
  options: LaunchOptions = {},
): Promise<ModuleManager> {
  const started = await startProject(
    prepareFromConfig,
    projectFolder,
    env,
    options,
  );
  return started.manager;
}

export async function launchFromBuild(
  projectFolder: string = ".",
  env: string = DEFAULT_ENV,
  options: BuildLaunchOptions = {},
): Promise<ModuleManager> {
  const started = await startProject(
    options.refreshConfig ? prepareFromRefreshedArtifact : prepareFromArtifact,
    projectFolder,
    env || DEFAULT_ENV,
    options,
  );
  return started.manager;
}

/**
 * Restarts the project for an edit of its configuration file, unless the
 * edit is one the runtime made itself through the module declaration
 * functions on the content the project last loaded: the module it describes
 * is already loaded, stopped or reloaded.
 */
async function restartUnlessOwnWrite(
  configPath: string,
  { previousHash, hash }: FileChange,
  restart: () => Promise<void>,
): Promise<void> {
  if (consumeOwnConfigWrite(configPath, previousHash, hash)) {
    Logger.Debug("Configuration file updated by the runtime, no restart");
    return;
  }
  Logger.Info("Configuration file changed, restarting project...");
  await restart();
}
