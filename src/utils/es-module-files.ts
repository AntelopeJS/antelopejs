import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isObject } from "./type-guards";

const RELOAD_PARAMETER = "ajs-reload";

interface TrackedFile {
  /** How often the file was evicted since it was first loaded. */
  evictions: number;
  /** Whether the file loaded as an ES module, which its name may not tell. */
  isESModule: boolean;
}

/**
 * The files Node's ES module loader may hold. It keeps every module, or the
 * error the module threw, under its URL for the life of the process, so an
 * evicted file is evaluated again only under a URL of its own.
 */
const trackedFiles = new Map<string, TrackedFile>();

function trackFile(filePath: string): TrackedFile {
  const tracked = trackedFiles.get(filePath) ?? {
    evictions: 0,
    isESModule: false,
  };
  trackedFiles.set(filePath, tracked);
  return tracked;
}

function currentUrl(url: string, { evictions }: TrackedFile): string {
  if (evictions === 0) {
    return url;
  }
  const current = new URL(url);
  current.searchParams.set(RELOAD_PARAMETER, String(evictions));
  return current.href;
}

/**
 * Whether the name or the package of a file makes it an ES module, whatever
 * its code. Node answers with the file itself when no package holds it.
 */
function isDeclaredESModule(filePath: string): boolean {
  if (/\.m[jt]s$/.test(filePath)) {
    return true;
  }
  if (!/\.[jt]s$/.test(filePath)) {
    return false;
  }
  const manifest = findPackageJSON(pathToFileURL(filePath));
  if (!manifest || path.basename(manifest) !== "package.json") {
    return false;
  }
  const content: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  return isObject(content) && content.type === "module";
}

/** Tracks a file about to load, so that evicting it counts even if the load fails. */
export function trackLoadedFile(filePath: string): void {
  trackFile(filePath);
}

/** Tracks a file that `require` loaded as an ES module. */
export function trackESModule(filePath: string): void {
  trackFile(filePath).isESModule = true;
}

/** The URL that imports the current copy of the file `url` names. */
export function currentImportUrl(url: string): string {
  return url.startsWith("file:")
    ? currentUrl(url, trackFile(fileURLToPath(url)))
    : url;
}

/**
 * The URL of the current copy of an ES module evicted since it loaded, or
 * `undefined` for a file that `require` loads afresh by itself.
 */
export function reloadedESModuleUrl(filePath: string): string | undefined {
  const tracked = trackedFiles.get(filePath);
  return tracked &&
    tracked.evictions > 0 &&
    (tracked.isESModule || isDeclaredESModule(filePath))
    ? currentUrl(pathToFileURL(filePath).href, tracked)
    : undefined;
}

/**
 * Gives the files `isEvicted` selects a new URL. Bun drops an ES module along
 * with its `require.cache` entry, so there a file keeps the URL it has.
 */
export function evictESModules(isEvicted: (filePath: string) => boolean): void {
  if (process.versions.bun) {
    return;
  }
  for (const [filePath, tracked] of trackedFiles) {
    if (isEvicted(filePath)) {
      tracked.evictions += 1;
    }
  }
}
