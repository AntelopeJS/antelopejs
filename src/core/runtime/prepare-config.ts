import { Logging } from "@antelopejs/interface-core/logging";
import path from "node:path";

import { NodeFileSystem } from "../filesystem";
import { INSTANCES_FOLDER } from "../modules";
import { pruneModuleCache } from "./cache-pruning";
import { memoizeLoaderContext } from "./launch-sequence";
import { buildModuleConfigs, createLoaderContext } from "./module-loading";
import { loadProjectConfig } from "./runtime-bootstrap";
import type { ConfiguredProject, WatchedModule } from "./runtime-types";
import {
  hashRestartFiles,
  listDeclaredLocalModules,
} from "./watch/project-watch";

const Logger = new Logging.Channel("loader");

/**
 * Prepare a project from its live `antelope.config.ts`, resolving and
 * downloading module sources at launch time.
 *
 * Backs `ajs project run` / `ajs project dev`.
 */
export async function prepareFromConfig(
  projectFolder: string,
  env: string,
): Promise<ConfiguredProject> {
  const readHashes = await hashRestartFiles(
    projectFolder,
    new NodeFileSystem(),
  );
  const { fs, normalizedConfig, warnings } = await loadProjectConfig(
    projectFolder,
    env,
  );
  const loadContext = memoizeLoaderContext(() =>
    createLoaderContext(normalizedConfig, fs),
  );
  let loaded: WatchedModule[] | undefined;

  return {
    fs,
    dev: true,
    logging: normalizedConfig.logging,
    loadContext,
    verify: async () => warnings.forEach((warning) => Logger.Warn(warning)),
    startUpdateCheck: async (stopping) => {
      const { startOutdatedModulesCheck } = await import("../modules").then(
        (entry) => entry.versionCheckerModule,
      );
      startOutdatedModulesCheck(normalizedConfig.modules, stopping);
    },
    createEntries: async () => {
      const context = await loadContext();
      const entries = await buildModuleConfigs(normalizedConfig, context);
      loaded = entries.map(({ manifest }) => manifest);
      await pruneModuleCache(context.cache, projectFolder, fs);
      return entries;
    },
    instanceRoot: path.join(normalizedConfig.cacheFolder, INSTANCES_FOLDER),
    readHashes,
    moduleSignatures: new Map(),
    cacheFolder: normalizedConfig.cacheFolder,
    listWatchedModules: async () =>
      loaded ?? listDeclaredLocalModules(normalizedConfig),
  };
}
