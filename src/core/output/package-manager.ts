import fs from "node:fs";
import path from "node:path";

import type { IFileSystem } from "../../types";
import { NodeFileSystem } from "../filesystem";
import { info, warning } from "./cli-ui";
import { loadChildProcess } from "./child-process";
import { packageJsonWith } from "./package-json-layout";
import {
  DEFAULT_PACKAGE_MANAGER,
  PACKAGE_MANAGER_NAMES,
  type PackageManagerName,
} from "./package-manager-name";
import { findPnpmWorkspaceRoot } from "./pnpm-workspace";
import { getProcessPalette } from "./tasks";
import { isObject, isString } from "../../utils";
const PACKAGE_MANAGER_PATTERN = /^(npm|yarn|pnpm)@([0-9A-Za-z._+-]+)$/;
const YARN_BERRY_PATTERN = /^yarn@(?:[2-9]|[1-9]\d|berry|stable)/;
function lockfilesOf(packageManager: PackageManagerName): readonly string[] {
  switch (packageManager) {
    case "npm":
      return ["npm-shrinkwrap.json", "package-lock.json"];
    case "yarn":
      return ["yarn.lock"];
    case "pnpm":
      return ["pnpm-lock.yaml"];
  }
}

/** Every lockfile name a module's package manager can write, npm, yarn or pnpm. */
export const MODULE_LOCKFILE_NAMES: readonly string[] =
  PACKAGE_MANAGER_NAMES.flatMap(lockfilesOf);

const FALLBACK_VERSIONS: Record<PackageManagerName, string> = {
  npm: "npm@10.2.4",
  yarn: "yarn@1.22.21",
  pnpm: "pnpm@10.6.5",
};

interface InstallPackagesParams {
  executable: string;
  packageList: string;
  isDev: boolean;
}

interface InstallDependenciesParams {
  executable: string;
  hasLockfile: boolean;
  /** Install the folder alone, as pnpm's `--ignore-workspace` does, even inside a workspace. */
  ignoreWorkspace: boolean;
  isLockfileFrozen: boolean;
  isLockfileUpdated: boolean;
  isProduction: boolean;
  /**
   * Relax peer dependency resolution. Only npm understands this flag; the other
   * package managers ignore peer conflicts or resolve them on their own.
   */
  useLegacyPeerDeps: boolean;
}

/** Yarn 2 and later share no install flag with Yarn 1. */
type CommandSet = PackageManagerName | "yarn-berry";

interface PackageManager {
  executable: string;
  name: PackageManagerName;
  commands: CommandSet;
}

type LockfileMode = "frozen" | "update";

type InstallPackagesCommandBuilder = (params: InstallPackagesParams) => string;
type InstallDependenciesCommandBuilder = (
  params: InstallDependenciesParams,
) => string;

function getLockfileFlag({
  isLockfileFrozen,
  isLockfileUpdated,
}: InstallDependenciesParams): string {
  if (isLockfileFrozen) {
    return "--frozen-lockfile";
  }
  return isLockfileUpdated ? "--no-frozen-lockfile" : "";
}

function compactCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

const INSTALL_COMMANDS: Record<CommandSet, InstallPackagesCommandBuilder> = {
  pnpm: ({ executable, packageList, isDev }) =>
    compactCommand(
      `${executable} install ${isDev ? "-D" : ""} ${packageList} -C . --lockfile-dir .`,
    ),
  yarn: ({ executable, packageList, isDev }) =>
    compactCommand(
      `${executable} add ${isDev ? "-D" : ""} ${packageList} -C . --lockfile-dir .`,
    ),
  "yarn-berry": ({ executable, packageList, isDev }) =>
    compactCommand(`${executable} add ${isDev ? "-D" : ""} ${packageList}`),
  npm: ({ executable, packageList, isDev }) =>
    compactCommand(
      `${executable} install ${isDev ? "--save-dev" : "--save"} ${packageList} -C . --lockfile-dir .`,
    ),
};

function getImmutableFlag({
  isLockfileFrozen,
  isLockfileUpdated,
}: InstallDependenciesParams): string {
  if (isLockfileFrozen) {
    return "--immutable";
  }
  return isLockfileUpdated ? "--no-immutable" : "";
}

const UNINSTALL_COMMANDS: Record<
  CommandSet,
  InstallDependenciesCommandBuilder
> = {
  pnpm: (params) =>
    compactCommand(
      `${params.executable} install ${params.isProduction ? "--prod" : ""} ${params.ignoreWorkspace ? "--ignore-workspace" : ""} ${getLockfileFlag(params)} ${params.hasLockfile ? "--prefer-offline" : ""}`,
    ),
  yarn: (params) =>
    compactCommand(
      `${params.executable} install ${params.isProduction ? "--production" : ""} ${getLockfileFlag(params)} ${params.hasLockfile ? "--prefer-offline" : ""}`,
    ),
  "yarn-berry": (params) =>
    compactCommand(`${params.executable} install ${getImmutableFlag(params)}`),
  npm: ({
    executable,
    hasLockfile,
    isLockfileFrozen,
    isProduction,
    useLegacyPeerDeps,
  }) =>
    compactCommand(
      `${executable} ${isLockfileFrozen ? "ci --prefer-offline" : `install${hasLockfile ? " --prefer-offline" : ""}`} ${isProduction ? "--omit=dev" : ""} ${useLegacyPeerDeps ? "--legacy-peer-deps" : ""}`,
    ),
};

/** A package and the exact version a targeted update moves it to. */
interface PackageTarget {
  name: string;
  version: string;
}

interface UpdatePackagesParams {
  executable: string;
  ignoreWorkspace: boolean;
  hasLockfile: boolean;
  targets: readonly PackageTarget[];
}

/**
 * The commands that move packages to exact versions. `update` may rewrite the
 * declared range in package.json; the caller puts the file back, then runs
 * `relock`, which brings the lockfile in line with the restored range.
 */
interface UpdatePackagesPlan {
  update: string;
  relock?: string;
}

type UpdatePackagesPlanBuilder = (
  params: UpdatePackagesParams,
) => UpdatePackagesPlan;

function exactVersions(targets: readonly PackageTarget[]): string {
  return targets.map(({ name, version }) => `${name}@${version}`).join(" ");
}

/**
 * Each plan installs exactly the target versions, never the newest copy a
 * declared range admits, and writes the lockfile. pnpm's `--no-save` keeps
 * package.json as it was. Neither npm nor yarn has an exact install that keeps
 * the range and moves the lockfile: npm's `install --no-save` leaves the
 * lockfile on the old copy, and yarn 1 has no such flag, so both save the
 * target as the range and the caller restores package.json. npm then re-reads
 * the lockfile against the restored range, which keeps the installed copy; the
 * yarn.lock entry stays keyed by the exact target, so a later yarn install
 * resolves the range afresh.
 */
const UPDATE_COMMANDS: Record<CommandSet, UpdatePackagesPlanBuilder> = {
  pnpm: ({ executable, ignoreWorkspace, targets }) => ({
    update: compactCommand(
      `${executable} update ${exactVersions(targets)} --no-save ${ignoreWorkspace ? "--ignore-workspace" : ""}`,
    ),
  }),
  yarn: ({ executable, targets }) => ({
    update: compactCommand(`${executable} upgrade ${exactVersions(targets)}`),
  }),
  "yarn-berry": ({ executable, targets }) => ({
    update: `${executable} up ${exactVersions(targets)}`,
  }),
  npm: ({ executable, hasLockfile, targets }) =>
    hasLockfile
      ? {
          update: compactCommand(
            `${executable} install ${exactVersions(targets)}`,
          ),
          relock: compactCommand(`${executable} install --package-lock-only`),
        }
      : {
          update: compactCommand(
            `${executable} install ${exactVersions(targets)} --no-save`,
          ),
        },
};

function isYarnBerry(packageManager: string | undefined): boolean {
  return YARN_BERRY_PATTERN.test(packageManager ?? "");
}

function normalizePackageManager(packageManager?: string): PackageManagerName {
  if (!packageManager) {
    return DEFAULT_PACKAGE_MANAGER;
  }
  return (
    PACKAGE_MANAGER_NAMES.find((name) => name === packageManager) ??
    DEFAULT_PACKAGE_MANAGER
  );
}

function commandSucceeds(command: string, cwd?: string): boolean {
  try {
    loadChildProcess().execSync(command, { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function hasCorepack(): boolean {
  return commandSucceeds("corepack --version");
}

function packageManagerName(packageManager?: string): PackageManagerName {
  return normalizePackageManager(
    packageManager?.match(PACKAGE_MANAGER_PATTERN)?.[1] ?? packageManager,
  );
}

/**
 * The corepack command that runs the package manager of the module in
 * `directory`, or `undefined` to run the bare binary. A corepack shim refuses
 * a bare binary when `packageManager` names no version, so corepack then gets
 * the fallback's major, whose command line flags match the ones used here.
 */
function corepackExecutable(
  directory: string,
  name: PackageManagerName,
  packageManager: string,
): string | undefined {
  if (PACKAGE_MANAGER_PATTERN.test(packageManager)) {
    return hasCorepack() ? `corepack ${packageManager}` : undefined;
  }
  if (commandSucceeds(`${name} --version`, directory)) {
    return undefined;
  }
  const fallback = `corepack ${FALLBACK_VERSIONS[name].split(".")[0]}`;
  return commandSucceeds(`${fallback} --version`, directory)
    ? fallback
    : undefined;
}

function resolvePackageManager(
  directory: string,
  packageManager?: string,
): PackageManager {
  const name = packageManagerName(packageManager);
  const corepack =
    packageManager === undefined
      ? undefined
      : corepackExecutable(directory, name, packageManager);
  return {
    executable: corepack ?? name,
    name,
    commands: isYarnBerry(packageManager) ? "yarn-berry" : name,
  };
}

async function hasPackageManagerLockfile(
  directory: string,
  packageManager: PackageManagerName,
  fileSystem: IFileSystem,
): Promise<boolean> {
  const lockfiles = lockfilesOf(packageManager);
  const matches = await Promise.all(
    lockfiles.map((lockfile) =>
      fileSystem.exists(path.join(directory, lockfile)),
    ),
  );
  return matches.includes(true);
}

/**
 * The package manager that installs the module in `directory` in the module
 * cache: the one its package.json names, or npm for a module on Yarn 2 or
 * later, which writes no `node_modules` by default and cannot leave out
 * development dependencies.
 */
async function getModuleCachePackageManager(
  directory: string,
  fileSystem: IFileSystem,
): Promise<string | undefined> {
  const declared = await getModulePackageManager(directory, fileSystem);
  return isYarnBerry(declared) ? undefined : declared;
}

/**
 * The lockfile that {@link getModuleCacheInstallCommand} wrote for the module
 * in `directory`, or `undefined` when it wrote none.
 */
export async function findModuleLockfile(
  directory: string,
  fileSystem: IFileSystem = new NodeFileSystem(),
): Promise<string | undefined> {
  const lockfiles = lockfilesOf(
    packageManagerName(
      await getModuleCachePackageManager(directory, fileSystem),
    ),
  );
  const matches = await Promise.all(
    lockfiles.map((lockfile) =>
      fileSystem.exists(path.join(directory, lockfile)),
    ),
  );
  return lockfiles.find((_, index) => matches[index]);
}

export async function getModulePackageManager(
  directory: string = ".",
  fileSystem: IFileSystem = new NodeFileSystem(),
): Promise<string | undefined> {
  try {
    const packageJsonPath = path.join(directory, "package.json");
    if (!(await fileSystem.exists(packageJsonPath))) {
      return undefined;
    }
    const packageJson: unknown = JSON.parse(
      await fileSystem.readFileString(packageJsonPath),
    );
    const packageManager = isObject(packageJson)
      ? packageJson.packageManager
      : undefined;
    if (!isString(packageManager) || packageManager === "") {
      return undefined;
    }
    return PACKAGE_MANAGER_PATTERN.test(packageManager) ||
      PACKAGE_MANAGER_NAMES.some((name) => name === packageManager)
      ? packageManager
      : undefined;
  } catch {
    return undefined;
  }
}

export function getPackageManagerWithVersion(packageManager: string): string {
  try {
    const versionOutput = loadChildProcess()
      .execSync(`${packageManager} --version`, {
        encoding: "utf8",
      })
      .trim();
    return `${packageManager}@${versionOutput}`;
  } catch {
    const fallbackVersion =
      FALLBACK_VERSIONS[normalizePackageManager(packageManager)];
    warning(
      `Could not detect ${packageManager} version, using ${fallbackVersion}`,
    );
    return fallbackVersion;
  }
}

export function savePackageManagerToPackageJson(
  packageManager: string,
  directory: string = ".",
): void {
  const packageJsonPath = path.join(directory, "package.json");

  if (!fs.existsSync(packageJsonPath)) {
    warning(`Could not find package.json at ${packageJsonPath}`);
    return;
  }

  try {
    const packageJsonContent: unknown = JSON.parse(
      fs.readFileSync(packageJsonPath, "utf8"),
    );
    if (!isObject(packageJsonContent)) {
      throw new TypeError(`${packageJsonPath} does not hold a JSON object`);
    }
    const currentPackageManager = packageJsonContent.packageManager;
    if (
      isString(currentPackageManager) &&
      currentPackageManager.match(PACKAGE_MANAGER_PATTERN)?.[1] ===
        packageManager
    ) {
      return;
    }
    const packageManagerWithVersion =
      getPackageManagerWithVersion(packageManager);
    fs.writeFileSync(
      packageJsonPath,
      packageJsonWith(
        packageJsonContent,
        "packageManager",
        packageManagerWithVersion,
      ),
    );
    info(`Package manager set to ${getProcessPalette().bold(packageManager)}`);
  } catch (err) {
    warning(
      `Could not update package.json with package manager setting: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function getInstallPackagesCommand(
  packages: string[] = [],
  isDev = false,
  directory: string = ".",
  fileSystem: IFileSystem = new NodeFileSystem(),
): Promise<string> {
  const packageManager = resolvePackageManager(
    directory,
    await getModulePackageManager(directory, fileSystem),
  );
  return INSTALL_COMMANDS[packageManager.commands]({
    executable: packageManager.executable,
    packageList: packages.join(" "),
    isDev,
  });
}

/** How {@link installDependenciesCommand} installs a folder. */
interface InstallCommandOptions {
  isProduction: boolean;
  lockfileMode: LockfileMode;
  useLegacyPeerDeps: boolean;
  /** Whether pnpm installs the folder alone, ignoring a workspace it is part of. */
  ignoreWorkspace: boolean;
  /** The package manager, with its version when package.json gives one. */
  packageManager: string | undefined;
}

async function installDependenciesCommand(
  directory: string,
  fileSystem: IFileSystem,
  options: InstallCommandOptions,
): Promise<string> {
  const packageManager = resolvePackageManager(
    directory,
    options.packageManager,
  );
  const hasLockfile = await hasPackageManagerLockfile(
    directory,
    packageManager.name,
    fileSystem,
  );
  return UNINSTALL_COMMANDS[packageManager.commands]({
    executable: packageManager.executable,
    hasLockfile,
    ignoreWorkspace: options.ignoreWorkspace,
    isLockfileFrozen: hasLockfile && options.lockfileMode === "frozen",
    isLockfileUpdated: options.lockfileMode === "update",
    isProduction: options.isProduction,
    useLegacyPeerDeps: options.useLegacyPeerDeps,
  });
}

/**
 * The command that installs the dependencies of the project or module in
 * `directory`. A folder that holds a `pnpm-workspace.yaml`, or that an
 * enclosing workspace lists in its `packages`, is installed through that
 * workspace, with its package manager and lockfile, so `workspace:`
 * dependencies resolve; any other folder is installed alone, ignoring a
 * workspace that encloses it.
 */
export async function getInstallCommand(
  directory: string = ".",
  isProduction = true,
  fileSystem: IFileSystem = new NodeFileSystem(),
  lockfileMode: LockfileMode = "frozen",
  useLegacyPeerDeps = false,
): Promise<string> {
  const workspaceRoot = await findPnpmWorkspaceRoot(directory, fileSystem);
  const root = workspaceRoot ?? directory;
  return installDependenciesCommand(root, fileSystem, {
    isProduction,
    lockfileMode,
    useLegacyPeerDeps,
    ignoreWorkspace: workspaceRoot === undefined,
    packageManager:
      (await getModulePackageManager(root, fileSystem)) ??
      (workspaceRoot === undefined ? undefined : "pnpm"),
  });
}

/**
 * The package manager whose lockfile `directory` holds, or `undefined` when it
 * holds none.
 */
async function packageManagerOfLockfile(
  directory: string,
  fileSystem: IFileSystem,
): Promise<PackageManagerName | undefined> {
  for (const name of PACKAGE_MANAGER_NAMES) {
    if (await hasPackageManagerLockfile(directory, name, fileSystem)) {
      return name;
    }
  }
  return undefined;
}

/**
 * The commands that move `targets` to exactly their versions in the project or
 * module in `directory`, never to a newer copy their declared range admits.
 * The caller restores package.json between `update` and `relock`, so a range is
 * never rewritten. A package manager the folder's package.json does not name is
 * the one whose lockfile the folder holds (npm, then yarn, then pnpm when it
 * holds several), then pnpm for a folder an enclosing workspace lists, then
 * npm. The package.json and the lockfile read are those of the workspace root
 * for a folder a pnpm workspace lists. A folder installed through a workspace
 * or alone follows {@link getInstallCommand}.
 *
 * The lockfile moves with the installed copy, so a package manager that keeps a
 * copy its lockfile already satisfies, as a plain install does, still
 * reaches the target.
 */
export async function getUpdatePackagesPlan(
  directory: string,
  targets: readonly PackageTarget[],
  fileSystem: IFileSystem = new NodeFileSystem(),
): Promise<UpdatePackagesPlan> {
  const workspaceRoot = await findPnpmWorkspaceRoot(directory, fileSystem);
  const root = workspaceRoot ?? directory;
  const packageManager = resolvePackageManager(
    root,
    (await getModulePackageManager(root, fileSystem)) ??
      (await packageManagerOfLockfile(root, fileSystem)) ??
      (workspaceRoot === undefined ? undefined : "pnpm"),
  );
  return UPDATE_COMMANDS[packageManager.commands]({
    executable: packageManager.executable,
    ignoreWorkspace: workspaceRoot === undefined,
    hasLockfile: await hasPackageManagerLockfile(
      root,
      packageManager.name,
      fileSystem,
    ),
    targets,
  });
}

/**
 * The command that installs a module in the module cache: production
 * dependencies, from its lockfile when it has one, with npm peer conflicts
 * relaxed, and always alone, ignoring any workspace that encloses the cache
 * or that the module declares. npm installs a module on Yarn 2 or later.
 */
export async function getModuleCacheInstallCommand(
  directory: string = ".",
  fileSystem: IFileSystem = new NodeFileSystem(),
): Promise<string> {
  return installDependenciesCommand(directory, fileSystem, {
    isProduction: true,
    lockfileMode: "frozen",
    useLegacyPeerDeps: true,
    ignoreWorkspace: true,
    packageManager: await getModuleCachePackageManager(directory, fileSystem),
  });
}

export function parsePackageInfoOutput(output: string): string {
  return output.replace(/\n/g, "").trim();
}
