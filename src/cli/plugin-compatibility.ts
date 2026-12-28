import { getProcessPalette, type CliProblem } from "../core/output";
import { satisfiesRange } from "../version-ranges";
import { CORE_PACKAGE_NAME } from "./core-version";
import {
  LOCAL_EXECUTABLE_SOURCE,
  type ExecutableSource,
  type ResolvedExecutable,
} from "./executable-lookup";
import {
  resolvePluginPackage,
  type PluginPackage,
  type PluginPackageLookup,
} from "./plugin-package";
import { officialPluginLabel, type OfficialPlugin } from "./plugin-registry";

interface CompatiblePluginResult {
  status: "compatible";
}

interface UnknownPluginPackageResult {
  status: "unknown";
}

interface IncompatiblePluginResult {
  status: "incompatible";
  requiredRange: string;
  pluginVersion?: string;
}

export type PluginCompatibility =
  | CompatiblePluginResult
  | UnknownPluginPackageResult
  | IncompatiblePluginResult;

/**
 * Whether a plugin, described by the `package.json` of its resolved
 * executable, supports the running core: its `peerDependencies` range on the
 * core must include `coreVersion`. A plugin without that range supports every
 * core, and an unreadable `package.json` gives an `unknown` result.
 */
export function evaluatePluginCompatibility(
  packageJson: PluginPackage | undefined,
  coreVersion: string,
): PluginCompatibility {
  if (!packageJson) {
    return { status: "unknown" };
  }
  const requiredRange = packageJson.peerDependencies?.[CORE_PACKAGE_NAME];
  if (!requiredRange || satisfiesRange(coreVersion, requiredRange)) {
    return { status: "compatible" };
  }
  return {
    status: "incompatible",
    requiredRange,
    pluginVersion: packageJson.version,
  };
}

export async function checkPluginCompatibility(
  executable: ResolvedExecutable,
  coreVersion: string,
  plugin: OfficialPlugin,
  lookup: PluginPackageLookup = {},
): Promise<PluginCompatibility> {
  const packageJson = await resolvePluginPackage(
    plugin.package,
    executable,
    lookup,
  );
  return evaluatePluginCompatibility(packageJson, coreVersion);
}

function formatUnknownPackageWarning(plugin: OfficialPlugin): string {
  return `Could not read the package.json of ${plugin.package}; skipping the compatibility check`;
}

/** How to update a plugin: `ajs update` never touches one the project installs. */
function updateFix(plugin: OfficialPlugin, source: ExecutableSource): string {
  const palette = getProcessPalette();
  return source === LOCAL_EXECUTABLE_SOURCE
    ? `Update ${plugin.package} in this project's package.json`
    : `Run ${palette.cyan("ajs update")} to update both, or ${palette.cyan(`ajs update ${plugin.name}`)} to update the plugin only`;
}

function describeIncompatibility(
  plugin: OfficialPlugin,
  coreVersion: string,
  compatibility: IncompatiblePluginResult,
  source: ExecutableSource,
): CliProblem {
  const pluginVersion = compatibility.pluginVersion
    ? `${plugin.package}@${compatibility.pluginVersion}`
    : plugin.package;
  return {
    title: `The ${officialPluginLabel(plugin)} plugin is not compatible with this CLI`,
    reason: `${pluginVersion} requires ${CORE_PACKAGE_NAME}@${compatibility.requiredRange}, but ${CORE_PACKAGE_NAME}@${coreVersion} is installed.`,
    fixes: [updateFix(plugin, source)],
  };
}

/**
 * What delegation does with a compatibility result: whether the plugin may
 * run, a warning to print when it runs anyway, or the problem that stops it.
 */
export interface CompatibilityReport {
  canDelegate: boolean;
  warning?: string;
  problem?: CliProblem;
}

type CompatibilityReporter = (
  plugin: OfficialPlugin,
  coreVersion: string,
  compatibility: PluginCompatibility,
  source: ExecutableSource,
) => CompatibilityReport;

const COMPATIBILITY_REPORTERS: Record<
  PluginCompatibility["status"],
  CompatibilityReporter
> = {
  compatible: () => ({ canDelegate: true }),
  unknown: (plugin) => ({
    canDelegate: true,
    warning: formatUnknownPackageWarning(plugin),
  }),
  incompatible: (plugin, coreVersion, compatibility, source) =>
    compatibility.status === "incompatible"
      ? {
          canDelegate: false,
          problem: describeIncompatibility(
            plugin,
            coreVersion,
            compatibility,
            source,
          ),
        }
      : { canDelegate: true },
};

export function reportCompatibility(
  plugin: OfficialPlugin,
  coreVersion: string,
  compatibility: PluginCompatibility,
  source: ExecutableSource,
): CompatibilityReport {
  return COMPATIBILITY_REPORTERS[compatibility.status](
    plugin,
    coreVersion,
    compatibility,
    source,
  );
}
