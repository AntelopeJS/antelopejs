import path from "node:path";

import type { IFileSystem } from "../../../types";
import {
  getProjectEnvPath,
  PROJECT_STATE_DIR,
  tryFindConfigPath,
} from "../../config";
import type { NodeFileSystem } from "../../filesystem";
import type { ModuleManifest } from "../../modules";
import { getWatchDirs } from "../module-loading";
import type { LoaderContext, LoaderContextProvider } from "../runtime-types";
import { FileHasher } from "./file-hasher";
import { FileWatcher } from "./file-watcher";

/**
 * Hashes `antelope.config.ts` and the project `.env` before the launch reads
 * them, so the watcher sees an edit made while the project starts.
 */
export async function hashRestartFiles(
  projectFolder: string,
  fs: NodeFileSystem,
): Promise<Map<string, string | undefined>> {
  const hasher = new FileHasher(fs);
  const configPath = await tryFindConfigPath(projectFolder, fs);
  const files = [getProjectEnvPath(projectFolder)];
  if (configPath) {
    files.push(path.resolve(configPath));
  }
  const hashes = new Map<string, string | undefined>();
  for (const file of files) {
    hashes.set(file, await hasher.hashFileIfPresent(file));
  }
  return hashes;
}

/**
 * A watcher that leaves out the project state folder and the module cache.
 * It watches nothing until a scan and `startWatching`.
 */
export function createProjectWatcher(
  fs: IFileSystem,
  projectFolder: string,
  loaderContext: LoaderContext,
): FileWatcher {
  const watcher = new FileWatcher(fs);
  watcher.excludePath(path.resolve(projectFolder, PROJECT_STATE_DIR));
  watcher.excludePath(path.resolve(projectFolder, loaderContext.cache.path));
  return watcher;
}

/**
 * Scans, into `watcher`, the watch folders of each local module among
 * `manifests`, under the module's name.
 *
 * @returns the names of the modules it scanned.
 */
export async function scanLocalModules(
  watcher: FileWatcher,
  manifests: Iterable<ModuleManifest>,
): Promise<string[]> {
  const scanned: string[] = [];
  for (const { name, folder, source } of manifests) {
    if (source.type === "local") {
      await watcher.scanModule(name, folder, getWatchDirs(source));
      scanned.push(name);
    }
  }
  return scanned;
}

/**
 * Hashes the watch folders of each local module among `manifests` before it
 * loads, so the watcher sees an edit made while the project starts.
 *
 * @returns the signature of each local module, by module name.
 */
export async function hashLocalModules(
  fs: IFileSystem,
  projectFolder: string,
  loaderContext: LoaderContext,
  manifests: Iterable<ModuleManifest>,
): Promise<Map<string, string>> {
  const watcher = createProjectWatcher(fs, projectFolder, loaderContext);
  const scanned = await scanLocalModules(watcher, manifests);
  return new Map(
    scanned.map((name) => [name, watcher.getModuleSignature(name)]),
  );
}

/**
 * Returns a function that hashes the watch folders of each local module among
 * the manifests it gets, as {@link hashLocalModules} does, and records each
 * signature in the launch's `moduleSignatures`, replacing the one a module
 * already has. It does nothing unless the launch is a watched one.
 */
export function recordLocalModules({
  moduleSignatures,
  project: { dev, fs, loadContext },
  request: { projectFolder, options },
}: {
  moduleSignatures: Map<string, string>;
  project: {
    dev: boolean;
    fs: IFileSystem;
    loadContext: LoaderContextProvider;
  };
  request: { projectFolder: string; options: { watch?: boolean } };
}): (manifests: Iterable<ModuleManifest>) => Promise<void> {
  return async (manifests) => {
    if (!dev || !options.watch) {
      return;
    }
    const hashed = await hashLocalModules(
      fs,
      projectFolder,
      await loadContext(),
      manifests,
    );
    for (const [name, signature] of hashed) {
      moduleSignatures.set(name, signature);
    }
  };
}
