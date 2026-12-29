import { realpathSync } from "node:fs";
import { join, win32 } from "node:path";

import {
  buildProcessInvocation,
  DEFAULT_PACKAGE_MANAGER,
  loadChildProcess,
  packageManagerExecutable,
  type PackageManagerName,
} from "../core/output";

const LATEST_TAG = "latest";
const GLOBAL_ROOT_TIMEOUT_MS = 5000;

export interface GlobalCommand {
  executable: string;
  args: string[];
}

export interface GlobalInstallation {
  packageManager: PackageManagerName;
  binaryPath: string;
}

export type GlobalInstallationDetector = () => GlobalInstallation | undefined;

type PathResolver = (target: string) => string;

export interface GlobalInstallationDetection {
  binaryPath?: string;
  resolvePath?: PathResolver;
  /** The Node.js executable: on Windows, npm installs globally next to it by default. */
  nodePath?: string;
  platform?: NodeJS.Platform;
}

interface GlobalLocationMarker {
  packageManager: PackageManagerName;
  pattern: RegExp;
}

function globalInstallArgs(
  packageManager: PackageManagerName,
  packageSpec: string,
): string[] {
  switch (packageManager) {
    case "npm":
      return ["install", "-g", packageSpec];
    case "pnpm":
      return ["add", "-g", packageSpec];
    case "yarn":
      return ["global", "add", packageSpec];
  }
}

function globalRootArgs(packageManager: PackageManagerName): string[] {
  return packageManager === "yarn" ? ["global", "dir"] : ["root", "-g"];
}

const GLOBAL_ROOT_SEGMENTS: Record<PackageManagerName, string[]> = {
  npm: [],
  pnpm: [],
  yarn: ["node_modules"],
};

const GLOBAL_LOCATION_MARKERS: GlobalLocationMarker[] = [
  { packageManager: "pnpm", pattern: /[\\/]pnpm[\\/]global[\\/]/i },
  {
    packageManager: "yarn",
    pattern: /[\\/]\.?yarn[\\/](?:data[\\/])?global[\\/]/i,
  },
  { packageManager: "npm", pattern: /[\\/]lib[\\/]node_modules[\\/]/i },
  { packageManager: "npm", pattern: /[\\/]npm[\\/]node_modules[\\/]/i },
];

const INSTALLED_PACKAGE = /[\\/]node_modules[\\/]/;

function resolveBinaryPath(
  binaryPath: string,
  resolvePath: PathResolver,
): string {
  try {
    return resolvePath(binaryPath);
  } catch {
    return binaryPath;
  }
}

/** The folder of the global npm packages of the Windows Node.js at `nodePath`, in lower case. */
function windowsNodeModules(nodePath: string): string {
  return win32
    .join(win32.dirname(nodePath), "node_modules", win32.sep)
    .toLowerCase();
}

/**
 * The global installation this CLI runs from. pnpm 11 and later launch it from
 * their global folder but keep its files in the store that projects share, so
 * the path it was launched from counts too, unless it links to a source
 * checkout.
 */
export function detectGlobalInstallation(
  detection: GlobalInstallationDetection = {},
): GlobalInstallation | undefined {
  const binaryPath = detection.binaryPath ?? process.argv[1] ?? "";
  if (!binaryPath) {
    return undefined;
  }
  const resolvePath = detection.resolvePath ?? realpathSync;
  const resolved = resolveBinaryPath(binaryPath, resolvePath);
  const locations = INSTALLED_PACKAGE.test(resolved)
    ? [resolved, binaryPath]
    : [resolved];
  const marker = GLOBAL_LOCATION_MARKERS.find(({ pattern }) =>
    locations.some((location) => pattern.test(location)),
  );
  if (marker) {
    return { packageManager: marker.packageManager, binaryPath: resolved };
  }
  const { nodePath = process.execPath, platform = process.platform } =
    detection;
  const isNextToNode =
    platform === "win32" &&
    resolved
      .toLowerCase()
      .startsWith(windowsNodeModules(resolveBinaryPath(nodePath, resolvePath)));
  return isNextToNode
    ? { packageManager: "npm", binaryPath: resolved }
    : undefined;
}

export function detectGlobalPackageManager(
  detection: GlobalInstallationDetection = {},
): PackageManagerName {
  return (
    detectGlobalInstallation(detection)?.packageManager ??
    DEFAULT_PACKAGE_MANAGER
  );
}

export function getGlobalInstallCommand(
  packageSpec: string,
  packageManager: PackageManagerName = detectGlobalPackageManager(),
  platform: NodeJS.Platform = process.platform,
): GlobalCommand {
  return {
    executable: packageManagerExecutable(packageManager, platform),
    args: globalInstallArgs(packageManager, packageSpec),
  };
}

export function getLatestPackageSpec(packageName: string): string {
  return `${packageName}@${LATEST_TAG}`;
}

export function getGlobalRootCommand(
  packageManager: PackageManagerName,
  platform: NodeJS.Platform = process.platform,
): GlobalCommand {
  return {
    executable: packageManagerExecutable(packageManager, platform),
    args: globalRootArgs(packageManager),
  };
}

export function formatGlobalCommand(command: GlobalCommand): string {
  return [command.executable, ...command.args].join(" ");
}

export type GlobalRootResolver = (
  packageManager: PackageManagerName,
) => Promise<string | undefined>;

export const nodeGlobalRootResolver: GlobalRootResolver = async (
  packageManager,
) => {
  const command = getGlobalRootCommand(packageManager);
  const invocation = buildProcessInvocation(command.executable, command.args);
  const result = loadChildProcess().spawnSync(
    invocation.executable,
    invocation.args,
    {
      encoding: "utf8",
      timeout: GLOBAL_ROOT_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    },
  );
  if (result.error || result.status !== 0) {
    return undefined;
  }
  const output = result.stdout.trim();
  return output
    ? join(output, ...GLOBAL_ROOT_SEGMENTS[packageManager])
    : undefined;
};
