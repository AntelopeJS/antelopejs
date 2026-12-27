import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { isObject, isString } from "./type-guards";

export interface ResolvedPackage {
  name: string;
  version: string | undefined;
  root: string;
  realRoot: string;
  entry: string;
  resolveFrom: string;
  antelopeJs?: { implements?: unknown; standalone?: unknown };
}

export type PathMatcher = (filePath: string) => boolean;

interface PackageJson {
  name?: string;
  version?: string;
  antelopeJs?: ResolvedPackage["antelopeJs"];
}

const RESOLVER_FILE = "__antelope_resolver__.js";
const realPathCache = new Map<string, string>();
const pathVariantsCache = new Map<string, string[]>();
let pathCacheGeneration = 0;

/**
 * Forgets every cached `realpath` lookup.
 *
 * Call it whenever the file layout may have changed on disk (a module was
 * installed, reinstalled or reloaded), so symlinks are resolved again.
 */
export function clearPathResolutionCache(): void {
  realPathCache.clear();
  pathVariantsCache.clear();
  pathCacheGeneration += 1;
}

/**
 * Increases each time the `realpath` cache is cleared, so derived caches can
 * tell they are stale.
 */
export function getPathResolutionCacheGeneration(): number {
  return pathCacheGeneration;
}

/**
 * The real path of `filePath`, or its resolved path when it does not exist.
 * Lookups are cached until `clearPathResolutionCache`.
 *
 * It is the path the module loader names the file by, so it matches the
 * `require.cache` keys and module filenames: on Windows the loader keeps
 * 8.3 short names such as `RUNNER~1`, which the native realpath expands.
 */
export function normalizeExistingPath(filePath: string): string {
  const resolvedPath = path.resolve(filePath);
  const cachedPath = realPathCache.get(resolvedPath);
  if (cachedPath !== undefined) {
    return cachedPath;
  }
  try {
    const realPath = realpathSync(resolvedPath);
    realPathCache.set(resolvedPath, realPath);
    return realPath;
  } catch {
    return resolvedPath;
  }
}

const POSIX_SEP = "/";

/**
 * The resolved path of `filePath` and, when it differs, its real path.
 *
 * The result is shared between calls and must not be modified. It is reused
 * only for an absolute POSIX path that exists, because that is the only input
 * whose resolution cannot change before `clearPathResolutionCache`: a relative
 * path follows the working directory, and a missing path may appear on disk.
 */
export function getPathVariants(filePath: string): string[] {
  const reusable = path.sep === POSIX_SEP && filePath.startsWith(POSIX_SEP);
  const cachedVariants = reusable ? pathVariantsCache.get(filePath) : undefined;
  if (cachedVariants) {
    return cachedVariants;
  }
  const logicalPath = path.resolve(filePath);
  const realPath = normalizeExistingPath(logicalPath);
  const variants =
    logicalPath === realPath ? [logicalPath] : [logicalPath, realPath];
  if (reusable && realPathCache.has(logicalPath)) {
    pathVariantsCache.set(filePath, variants);
  }
  return variants;
}

function isVariantWithin(fileVariant: string, folderVariant: string): boolean {
  if (path.sep === POSIX_SEP) {
    return (
      fileVariant === folderVariant ||
      fileVariant.startsWith(
        folderVariant.endsWith(POSIX_SEP)
          ? folderVariant
          : `${folderVariant}${POSIX_SEP}`,
      )
    );
  }
  const relativePath = path.relative(folderVariant, fileVariant);
  return (
    relativePath === "" ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== ".." &&
      !path.isAbsolute(relativePath))
  );
}

/**
 * Whether any file variant lies inside any folder variant. Both lists must come
 * from `getPathVariants`, so every entry is a resolved absolute path.
 */
export function areVariantsWithin(
  fileVariants: readonly string[],
  folderVariants: readonly string[],
): boolean {
  return fileVariants.some((fileVariant) =>
    folderVariants.some((folderVariant) =>
      isVariantWithin(fileVariant, folderVariant),
    ),
  );
}

/**
 * Builds a reusable test for "is this file inside `folderPath`", resolving
 * the folder's path variants once instead of on every call.
 */
export function createPathWithinMatcher(folderPath: string): PathMatcher {
  const folderVariants = getPathVariants(folderPath);
  return (filePath) =>
    areVariantsWithin(getPathVariants(filePath), folderVariants);
}

/**
 * `resolvedPath` in the form under which a file lies in a folder exactly when
 * it equals the folder or continues it with a separator: without the separator
 * that ends a filesystem root, and in one case on Windows, where
 * `path.relative` ignores case.
 */
function toPathKey(resolvedPath: string): string {
  const key =
    path.sep === POSIX_SEP ? resolvedPath : resolvedPath.toLowerCase();
  return key.endsWith(path.sep) ? key.slice(0, -path.sep.length) : key;
}

const PRESERVE_SYMLINKS_FLAG = "--preserve-symlinks";

function isPreserveSymlinksFlag(argument: string): boolean {
  const [name] = argument.split("=", 1);
  return name.replaceAll("_", "-") === PRESERVE_SYMLINKS_FLAG;
}

function loaderPreservesSymlinks(): boolean {
  return (
    process.env.NODE_PRESERVE_SYMLINKS === "1" ||
    process.execArgv.some(isPreserveSymlinksFlag) ||
    (process.env.NODE_OPTIONS ?? "").split(/\s+/).some(isPreserveSymlinksFlag)
  );
}

/**
 * Builds a lookup from a key of `require.cache` to the value of every folder
 * in `entries` that holds the file, under the rule of
 * {@link createPathWithinMatcher}. It looks up the folders above the file
 * instead of comparing the file with each folder, so it costs about the same
 * for one folder and for thousands. The module loader already names each
 * loaded file by its real path, the one `normalizeExistingPath` returns, so
 * the file side is not resolved again: a scan of the cache costs no filesystem
 * call per loaded file. Under `--preserve-symlinks` the loader keeps link
 * paths, so each key is resolved as {@link createPathWithinMatcher} does.
 */
export function createLoadedFileLookup<T>(
  entries: Iterable<readonly [folderPath: string, value: T]>,
): (loadedFile: string) => T[] {
  const valuesByFolder = new Map<string, T[]>();
  for (const [folderPath, value] of entries) {
    for (const folder of getPathVariants(folderPath).map(toPathKey)) {
      const values = valuesByFolder.get(folder) ?? [];
      values.push(value);
      valuesByFolder.set(folder, values);
    }
  }
  const folderLengths = new Set(
    [...valuesByFolder.keys()].map(({ length }) => length),
  );
  const listFileVariants = loaderPreservesSymlinks()
    ? getPathVariants
    : (loadedFile: string) => [path.resolve(loadedFile)];
  return (loadedFile) => {
    const found: T[] = [];
    for (const file of listFileVariants(loadedFile).map(toPathKey)) {
      for (const length of folderLengths) {
        if (length === file.length || file[length] === path.sep) {
          found.push(...(valuesByFolder.get(file.slice(0, length)) ?? []));
        }
      }
    }
    return found;
  };
}

/** Tests whether a key of `require.cache` is a file inside one of `folderPaths`. */
export function createLoadedFileMatcher(...folderPaths: string[]): PathMatcher {
  const findFolders = createLoadedFileLookup(
    folderPaths.map((folderPath) => [folderPath, folderPath]),
  );
  return (loadedFile) => findFolders(loadedFile).length > 0;
}

export function isPathWithin(filePath: string, folderPath: string): boolean {
  return createPathWithinMatcher(folderPath)(filePath);
}

interface RawPackageJson {
  version?: unknown;
  antelopeJs?: unknown;
}

function readVersion(manifest: RawPackageJson): string | undefined {
  if (isString(manifest.version)) {
    return manifest.version;
  }
  return manifest.version ? JSON.stringify(manifest.version) : undefined;
}

function readAntelopeJs(manifest: RawPackageJson): PackageJson["antelopeJs"] {
  if (isObject(manifest.antelopeJs)) {
    return manifest.antelopeJs;
  }
  return manifest.antelopeJs ? {} : undefined;
}

/**
 * Reads the fields the resolver needs. A truthy `version` that is not a string
 * (npm installs a local package whose version is a number) stays resolvable as
 * the text it prints as, which is no valid semver and never satisfies a range.
 * A truthy `antelopeJs` that is not an object still marks an AntelopeJS package
 * with nothing declared. Falsy values read as absent.
 */
function parsePackageJson(text: string): PackageJson | undefined {
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed)) {
    return undefined;
  }
  return {
    name: isString(parsed.name) ? parsed.name : undefined,
    version: readVersion(parsed),
    antelopeJs: readAntelopeJs(parsed),
  };
}

function readPackageJson(packageRoot: string): PackageJson | undefined {
  try {
    return parsePackageJson(
      readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
}

function createResolvedPackage(
  packageRoot: string,
  entry: string,
  resolveFrom: string,
  manifest: PackageJson,
): ResolvedPackage | undefined {
  if (!manifest.name || !manifest.version) {
    return undefined;
  }
  return {
    name: manifest.name,
    version: manifest.version,
    root: path.resolve(packageRoot),
    realRoot: normalizeExistingPath(packageRoot),
    entry: path.resolve(entry),
    resolveFrom: path.resolve(resolveFrom),
    antelopeJs: manifest.antelopeJs,
  };
}

export function findPackageFromEntry(
  entry: string,
  packageName: string,
  resolveFrom: string,
): ResolvedPackage | undefined {
  let currentFolder = statSync(entry).isDirectory()
    ? entry
    : path.dirname(entry);
  while (true) {
    const manifest = readPackageJson(currentFolder);
    if (manifest?.name === packageName) {
      return createResolvedPackage(currentFolder, entry, resolveFrom, manifest);
    }
    const parentFolder = path.dirname(currentFolder);
    if (parentFolder === currentFolder) {
      return undefined;
    }
    currentFolder = parentFolder;
  }
}

function requireFrom(folder: string): NodeJS.Require {
  return createRequire(path.join(path.resolve(folder), RESOLVER_FILE));
}

interface ResolutionManifest {
  name: unknown;
  declaresExports: boolean;
}

function readResolutionManifest(
  packageRoot: string,
): ResolutionManifest | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    );
    return isObject(parsed)
      ? {
          name: parsed.name,
          declaresExports:
            parsed.exports !== undefined && parsed.exports !== null,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the loader resolves `packageName` from `folder` by self-reference:
 * the nearest package.json above `folder`, short of a `node_modules` folder,
 * names `packageName` and declares `exports`. True as well when that
 * package.json cannot be read, so the loader reports it as it always did.
 */
function resolvesBySelfReference(folder: string, packageName: string): boolean {
  let current = path.resolve(folder);
  while (path.basename(current) !== "node_modules") {
    if (existsSync(path.join(current, "package.json"))) {
      const manifest = readResolutionManifest(current);
      return (
        manifest === undefined ||
        (manifest.name === packageName && manifest.declaresExports)
      );
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
  return false;
}

/**
 * The entry of `packageName` as seen from `fromFolder`, read from the disk as
 * it is now. The module loader keeps the real path of every
 * `node_modules/<name>` link it followed for the life of the process, so once
 * a package manager relinks the folder to another version, a plain
 * `require.resolve` still names the old copy. The folder is found and its
 * links followed without that cache, then the entry is resolved inside it:
 * through its `exports`, or as a folder, as the loader does for a bare name.
 * A package `fromFolder` self-references, a package found nowhere on the
 * lookup path, and every package under `--preserve-symlinks` keep the
 * loader's resolution, which follows no cached link.
 */
function resolveCurrentEntry(packageName: string, fromFolder: string): string {
  const resolver = requireFrom(fromFolder);
  const folder =
    loaderPreservesSymlinks() ||
    resolvesBySelfReference(fromFolder, packageName)
      ? undefined
      : (resolver.resolve.paths(packageName) ?? [])
          .map((lookupFolder) => path.join(lookupFolder, packageName))
          .find((candidate) =>
            existsSync(path.join(candidate, "package.json")),
          );
  if (folder === undefined) {
    return resolver.resolve(packageName);
  }
  const root = realpathSync(folder);
  return requireFrom(root).resolve(
    readResolutionManifest(root)?.declaresExports ? packageName : root,
  );
}

export function resolvePackage(
  packageName: string,
  fromFolder: string,
): ResolvedPackage | undefined {
  try {
    const entry = resolveCurrentEntry(packageName, fromFolder);
    return findPackageFromEntry(entry, packageName, fromFolder);
  } catch {
    return undefined;
  }
}

export function resolvePackageAtRoot(
  packageName: string,
  packageRoot: string,
  version: string | undefined,
): ResolvedPackage {
  const root = path.resolve(packageRoot);
  return {
    name: packageName,
    version,
    root,
    realRoot: normalizeExistingPath(root),
    entry: root,
    resolveFrom: root,
  };
}
