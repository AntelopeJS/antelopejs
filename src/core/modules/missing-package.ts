import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { isString } from "../../utils";
import type { ModuleManifest } from "./module-manifest";

const NOT_FOUND_CODES: ReadonlySet<string> = new Set([
  "MODULE_NOT_FOUND",
  "ERR_MODULE_NOT_FOUND",
]);
const NOT_FOUND_REQUEST = /^Cannot find (?:module|package) '([^']+)'/;

/**
 * Thrown when a module's code loads a package the module declares as a
 * dependency and that package is not installed. Its first line names the
 * module, the package, then `fix`, which defaults to the CLI steps: install
 * the module's dependencies, then `ajs project modules install`.
 */
export class MissingPackageError extends Error {
  constructor(
    readonly moduleId: string,
    readonly packageName: string,
    cause: Error,
    fix = `Install the dependencies of ${moduleId}, then run 'ajs project modules install' to add the modules that implement its interfaces.`,
  ) {
    super(
      `${moduleId} requires ${packageName}, which is not installed. ${fix}`,
      { cause },
    );
    this.name = "MissingPackageError";
  }
}

function notFoundRequest(error: Error): string | undefined {
  const { code }: NodeJS.ErrnoException = error;
  if (!isString(code) || !NOT_FOUND_CODES.has(code)) {
    return undefined;
  }
  return NOT_FOUND_REQUEST.exec(error.message)?.[1];
}

/**
 * Whether a folder Node searches from the real path of `fromFolder` holds the
 * package's `package.json`. A package counts as installed without a JavaScript
 * entry `require` can load, as a types-only or `bin`-only package has none.
 * The search paths are those of `<package>/package.json`, which Node gives
 * for a package named like a builtin too.
 */
export function isPackageInstalled(
  packageName: string,
  fromFolder: string,
): boolean {
  const searchPaths = createRequire(
    path.join(realpathSync(fromFolder), "__antelope_resolver__.js"),
  ).resolve.paths(`${packageName}/package.json`);
  return (searchPaths ?? []).some((folder) =>
    existsSync(path.join(folder, packageName, "package.json")),
  );
}

/**
 * Names the package behind a module's failed load when Node could not find a
 * package the module declares in `dependencies` or `optionalDependencies`,
 * and no `node_modules` folder above the module's real folder holds its
 * `package.json`. Returns `undefined` for any other failure, such as a
 * missing subpath of a package or a request a dependency of the module made.
 */
export function findMissingPackage(
  {
    name,
    folder,
    manifest,
  }: Pick<ModuleManifest, "name" | "folder" | "manifest">,
  error: Error,
  fix?: string,
): MissingPackageError | undefined {
  const packageName = notFoundRequest(error);
  if (packageName === undefined) {
    return undefined;
  }
  const declared = {
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
  };
  if (
    !Object.hasOwn(declared, packageName) ||
    isPackageInstalled(packageName, folder)
  ) {
    return undefined;
  }
  return new MissingPackageError(name, packageName, error, fix);
}
