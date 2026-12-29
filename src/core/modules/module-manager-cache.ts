import { type Dirent, readdirSync } from "node:fs";
import * as path from "node:path";

import {
  clearPathResolutionCache,
  createLoadedFileLookup,
  createLoadedFileMatcher,
  createPathWithinMatcher,
  evictCachedFiles,
  isPathWithin,
  normalizeExistingPath,
  type PathMatcher,
} from "../../utils";
import type { InterfaceInstances } from "../resolution";
import { INTERFACE_CORE_PACKAGE } from "./module-manager-bindings";
import {
  type InterfacePackagePlan,
  type ManagerContext,
} from "./module-manager-context";
import { resolveManifestEntryFile } from "./module-manifest";

const NODE_MODULES = "node_modules";

export function unrequireModuleFiles(
  this: ManagerContext,
  moduleId: string,
  shouldPreserveInterfaceGraph = true,
): void {
  clearPathResolutionCache();
  this.evictModuleFiles([moduleId], shouldPreserveInterfaceGraph);
}

/**
 * Evicts the files of every module in `moduleIds` in one scan of the require
 * cache. Each module decides on its own files alone, so a module nested in the
 * `node_modules` of another is evicted although the other avoids it.
 */
export function evictModuleFiles(
  this: ManagerContext,
  moduleIds: Iterable<string>,
  shouldPreserveInterfaceGraph: boolean,
): void {
  const findSelections = createLoadedFileLookup(
    [...moduleIds].flatMap((moduleId) =>
      selectModuleFiles(this, moduleId, shouldPreserveInterfaceGraph),
    ),
  );
  evictCachedFiles((filePath) =>
    findSelections(filePath).some((isSelected) => isSelected(filePath)),
  );
}

/** Each root of a module, with the test for the files under it to evict. */
function selectModuleFiles(
  context: ManagerContext,
  moduleId: string,
  shouldPreserveInterfaceGraph: boolean,
): [root: string, isSelected: PathMatcher][] {
  const entry = context.loaded.get(moduleId);
  if (!entry) {
    return [];
  }

  const moduleRoots = collectModuleRoots(
    path.resolve(entry.module.manifest.folder),
  );
  const moduleEntryFile = resolveManifestEntryFile(entry.module.manifest);
  const isInModule = matchAny(moduleRoots.map(createPathWithinMatcher));
  const isAvoided = createLoadedFileMatcher(
    ...context.collectAvoidedFolders(moduleId, moduleRoots, isInModule),
  );

  const isLoadedInModule = createLoadedFileMatcher(...moduleRoots);
  const isKept = (filePath: string) =>
    isLoadedInModule(filePath) && filePath !== moduleEntryFile;
  const preserved = shouldPreserveInterfaceGraph
    ? withLoadedImports(
        Object.keys(require.cache).filter(
          (filePath) =>
            isKept(filePath) &&
            context.belongsToInterfacePackageTree(filePath, isInModule),
        ),
        isKept,
      )
    : new Set<string>();
  const isSelected: PathMatcher = (filePath) =>
    !preserved.has(filePath) && !isAvoided(filePath);
  return moduleRoots.map((root) => [root, isSelected]);
}

/**
 * `files` and every loaded file they import, directly or not, that `isKept`
 * accepts. A preserved interface file keeps the exports of what it imports, so
 * evicting one of those would give the next generation a second copy of it.
 */
function withLoadedImports(files: string[], isKept: PathMatcher): Set<string> {
  const reached = new Set(files);
  for (const filePath of reached) {
    for (const { filename } of require.cache[filePath]?.children ?? []) {
      if (isKept(filename)) {
        reached.add(filename);
      }
    }
  }
  return reached;
}

function matchAny(matchers: readonly PathMatcher[]): PathMatcher {
  return (filePath) => matchers.some((matches) => matches(filePath));
}

/**
 * The folder of a module and the real target of each symbolic link in its
 * own tree, outside its `node_modules`. The module loader names a file by its
 * real path, so a module whose code folder links to a checkout elsewhere has
 * its files cached under that checkout's paths, not under its own folder. A
 * link to a folder that holds the module, such as `..`, adds nothing.
 */
function collectModuleRoots(moduleFolder: string): string[] {
  const roots = [moduleFolder];
  const pending = [moduleFolder];
  for (let folder = pending.pop(); folder; folder = pending.pop()) {
    for (const child of readFolder(folder)) {
      if (child.name === NODE_MODULES) {
        continue;
      }
      const childPath = path.join(folder, child.name);
      if (child.isDirectory()) {
        pending.push(childPath);
      } else if (child.isSymbolicLink()) {
        const target = normalizeExistingPath(childPath);
        if (!isPathWithin(moduleFolder, target)) {
          roots.push(target);
        }
      }
    }
  }
  return roots;
}

function readFolder(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function collectAvoidedFolders(
  this: ManagerContext,
  moduleId: string,
  moduleRoots: readonly string[],
  isInModule: PathMatcher,
): string[] {
  const avoidedFolders = new Set<string>(
    moduleRoots.map((root) => path.join(root, NODE_MODULES)),
  );
  for (const [id, other] of this.loaded) {
    if (id !== moduleId && isInModule(other.module.manifest.folder)) {
      avoidedFolders.add(path.resolve(other.module.manifest.folder));
    }
  }
  return [...avoidedFolders];
}

export function belongsToInterfacePackageTree(
  this: ManagerContext,
  filePath: string,
  isInModule: PathMatcher,
): boolean {
  const root = this.resolver.getInterfaceGraphRoot(filePath);
  if (!root) {
    return false;
  }
  return isInModule(path.resolve(root));
}

/**
 * Drops every copy of the planned interface packages from the require cache,
 * the canonical one and each consumer's, so the next generation can choose its
 * canonical copy afresh. `@antelopejs/interface-core` stays: the core itself
 * implements it. So does a copy that another runtime of the process uses.
 */
export function evictInterfacePackageCopies(
  plans: ReadonlyMap<string, InterfacePackagePlan>,
  instances: InterfaceInstances,
): void {
  const packageRoots = [...plans]
    .filter(([packageName]) => packageName !== INTERFACE_CORE_PACKAGE)
    .flatMap(([, plan]) => [
      plan.canonicalPackage,
      ...plan.consumers.flatMap(({ resolvedPackage }) =>
        resolvedPackage ? [resolvedPackage] : [],
      ),
    ])
    .filter(({ realRoot }) => !instances.isUsedElsewhere(realRoot))
    .flatMap(({ root, realRoot }) => [root, realRoot]);
  evictCachedFiles(createLoadedFileMatcher(...packageRoots));
}
