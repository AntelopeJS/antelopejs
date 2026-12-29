import { readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { PackageManagerName } from "../core/output";
import { isObject, isString } from "../utils";
import { CORE_PACKAGE_NAME } from "./core-version";
import {
  PATH_EXECUTABLE_SOURCE,
  type ResolvedExecutable,
} from "./executable-lookup";
import {
  detectGlobalPackageManager,
  nodeGlobalRootResolver,
  type GlobalRootResolver,
} from "./global-package-manager";

const PACKAGE_JSON = "package.json";
const NODE_MODULES = "node_modules";
const MAX_LOOKUP_DEPTH = 12;

export interface PluginPackageReader {
  realpath(target: string): Promise<string>;
  readFile(target: string): Promise<string>;
  /** The names of the symbolic links in `directory`. */
  readLinks(directory: string): Promise<string[]>;
}

export interface PluginPackage {
  name?: string;
  version?: string;
  peerDependencies?: Record<string, string>;
}

export interface PluginPackageLookup {
  reader?: PluginPackageReader;
  packageManager?: PackageManagerName;
  resolveGlobalRoot?: GlobalRootResolver;
}

const nodePluginPackageReader: PluginPackageReader = {
  realpath: (target) => realpath(target),
  readFile: (target) => readFile(target, "utf8"),
  readLinks: async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => entry.name);
  },
};

function parsePluginPackage(text: string): PluginPackage | undefined {
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed)) {
    return undefined;
  }
  const { name, version, peerDependencies } = parsed;
  let ranges: Record<string, string> | undefined;
  if (isObject(peerDependencies)) {
    ranges = {};
    for (const [packageName, range] of Object.entries(peerDependencies)) {
      if (isString(range)) {
        ranges[packageName] = range;
      } else if (packageName === CORE_PACKAGE_NAME && range) {
        return undefined;
      }
    }
  }
  return {
    name: isString(name) ? name : undefined,
    version: isString(version) ? version : undefined,
    ...(ranges && { peerDependencies: ranges }),
  };
}

async function readPackageJson(
  directory: string,
  reader: PluginPackageReader,
): Promise<PluginPackage | undefined> {
  try {
    return parsePluginPackage(
      await reader.readFile(join(directory, PACKAGE_JSON)),
    );
  } catch {
    return undefined;
  }
}

async function resolveRealPath(
  target: string,
  reader: PluginPackageReader,
): Promise<string> {
  try {
    return await reader.realpath(target);
  } catch {
    return target;
  }
}

async function readPackageFromDirectory(
  packageName: string,
  directory: string,
  reader: PluginPackageReader,
): Promise<PluginPackage | undefined> {
  const own = await readPackageJson(directory, reader);
  if (own?.name === packageName) {
    return own;
  }
  const installed = await readPackageJson(
    join(directory, NODE_MODULES, packageName),
    reader,
  );
  return installed?.name === packageName ? installed : undefined;
}

/**
 * Walks up from the binary, accepting either the package the binary lives in
 * (symlinked bin entries) or a `node_modules/<package>` sibling of the
 * directory holding the binary (package-manager shims such as pnpm's).
 */
async function readPackageFromBinary(
  packageName: string,
  executablePath: string,
  reader: PluginPackageReader,
): Promise<PluginPackage | undefined> {
  let directory = dirname(await resolveRealPath(executablePath, reader));

  for (let depth = 0; depth < MAX_LOOKUP_DEPTH; depth += 1) {
    const packageJson = await readPackageFromDirectory(
      packageName,
      directory,
      reader,
    );
    if (packageJson) {
      return packageJson;
    }
    const parent = dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
  return undefined;
}

/**
 * pnpm 11 and later give each global installation a folder of its own under the
 * global root, and keep a link to each one still installed. A folder without a
 * link is a leftover that can hold an older version.
 */
async function readPackageFromLinkedInstallations(
  packageName: string,
  globalRoot: string,
  reader: PluginPackageReader,
): Promise<PluginPackage | undefined> {
  const links = await reader.readLinks(globalRoot).catch(() => []);
  for (const link of links) {
    const packageJson = await readPackageJson(
      join(globalRoot, link, NODE_MODULES, packageName),
      reader,
    );
    if (packageJson) {
      return packageJson;
    }
  }
  return undefined;
}

async function readPackageFromGlobalRoot(
  packageName: string,
  lookup: PluginPackageLookup,
  reader: PluginPackageReader,
): Promise<PluginPackage | undefined> {
  const resolveGlobalRoot = lookup.resolveGlobalRoot ?? nodeGlobalRootResolver;
  const packageManager = lookup.packageManager ?? detectGlobalPackageManager();
  const globalRoot = await resolveGlobalRoot(packageManager);
  if (!globalRoot) {
    return undefined;
  }
  const hoisted = await readPackageJson(join(globalRoot, packageName), reader);
  if (hoisted || packageManager !== "pnpm") {
    return hoisted;
  }
  return readPackageFromLinkedInstallations(packageName, globalRoot, reader);
}

/**
 * Reads the package.json of the package the resolved binary belongs to. The
 * global installation root is only consulted for a binary that came from
 * `PATH`, so a project-local plugin never reports the globally installed
 * version.
 */
export async function resolvePluginPackage(
  packageName: string,
  executable: ResolvedExecutable,
  lookup: PluginPackageLookup = {},
): Promise<PluginPackage | undefined> {
  const reader = lookup.reader ?? nodePluginPackageReader;
  const fromBinary = await readPackageFromBinary(
    packageName,
    executable.path,
    reader,
  );
  if (fromBinary || executable.source !== PATH_EXECUTABLE_SOURCE) {
    return fromBinary;
  }
  return readPackageFromGlobalRoot(packageName, lookup, reader);
}
