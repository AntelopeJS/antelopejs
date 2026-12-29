import { isModuleNamespaceObject } from "node:util/types";

import { evictESModules, trackESModule } from "./es-module-files";
import { createLoadedFileMatcher } from "./package-resolution";

/**
 * Removes the cached files `isEvicted` selects, and every link to them from
 * the files that were cached: Node lists the files a module required in its
 * `children`, and keeps the module that first required a file as its
 * `parent`. A file that stays would keep every evicted copy in memory. The
 * links between evicted files go too, because Node also keeps a private link
 * to a kept file's requirer, which would otherwise hold that whole load. An
 * entry may lack `children`: Node caches an imported JSON file as its bare
 * exports. An ES module also stays in the cache of Node's ES module loader, so
 * the selected ones get a new URL to load by.
 */
export function evictCachedFiles(
  isEvicted: (filePath: string) => boolean,
): void {
  const cached = Object.entries(require.cache);
  const evicted = new Set<unknown>();
  for (const [filePath, file] of cached) {
    if (isEvicted(filePath)) {
      evicted.add(file);
      if (isModuleNamespaceObject(file?.exports)) {
        trackESModule(filePath);
      }
      delete require.cache[filePath];
    }
  }
  evictESModules(isEvicted);
  if (evicted.size === 0) {
    return;
  }
  for (const [, file] of cached) {
    if (!file) {
      continue;
    }
    if (file.children?.some((child) => evicted.has(child))) {
      file.children = file.children.filter((child) => !evicted.has(child));
    }
    if (evicted.has(file.parent)) {
      file.parent = undefined;
    }
  }
}

/** Evicts every cached file whose path lies inside `folder`. */
export function evictFolder(folder: string): void {
  evictCachedFiles(createLoadedFileMatcher(folder));
}
