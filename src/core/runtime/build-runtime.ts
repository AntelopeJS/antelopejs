import { Logging } from "@antelopejs/interface-core/logging";
import path from "node:path";

import type { IFileSystem } from "../../types";
import type { LoadedConfig } from "../config";
import type { NodeFileSystem } from "../filesystem";
import { CliError } from "../output";
import {
  type BuildArtifact,
  type BuildImportOverride,
  type BuildModuleEntry,
  computeConfigHash,
  createBuildArtifact,
  getBuildArtifactPath,
  hashResolvedConfig,
  type InterfaceConnectionRef,
  loadBuildConfig,
  type ModuleConfig,
  ModuleManifest,
  readBuildArtifact,
  writeBuildArtifact,
} from "../modules";
import type {
  ModuleManifestEntry,
  ModuleOverrideMap,
  NormalizedLoadedConfig,
} from "./runtime-types";
import { toModuleConfig } from "./module-loading";

const STALE_BUILD_WARNING = `Configuration has changed since last build. Run 'ajs project build' to update.`;
const BUILD_MISSING_REBUILD_HINT = "Run 'ajs project build --env <env>' first.";

function mapBuildImportOverrides(
  overrides?: ModuleOverrideMap,
): BuildImportOverride[] | undefined {
  if (!overrides || overrides.size === 0) {
    return undefined;
  }

  const entries: BuildImportOverride[] = [];
  for (const [interfaceName, modules] of overrides.entries()) {
    for (const { module, id } of modules) {
      const entry: BuildImportOverride = { interface: interfaceName, id };
      if (module !== undefined) {
        entry.source = module;
      }
      entries.push(entry);
    }
  }

  return entries;
}

function mapArtifactImportOverrides(
  overrides?: BuildImportOverride[],
): ModuleOverrideMap | undefined {
  if (!overrides || overrides.length === 0) {
    return undefined;
  }

  const mapped: ModuleOverrideMap = new Map();
  overrides.forEach((override) => {
    const entries = mapped.get(override.interface) ?? [];
    const entry: InterfaceConnectionRef = {
      module: override.source,
      id: override.id,
    };
    entries.push(entry);
    mapped.set(override.interface, entries);
  });

  return mapped;
}

export type SerializedModuleConfig = Pick<
  BuildModuleEntry,
  | "config"
  | "importOverrides"
  | "disabledExports"
  | "exportPriority"
  | "optional"
>;

export function serializeModuleConfig(
  config: ModuleConfig,
): SerializedModuleConfig {
  return {
    config: config.config,
    importOverrides: mapBuildImportOverrides(config.importOverrides),
    disabledExports: config.disabledExports
      ? Array.from(config.disabledExports)
      : undefined,
    exportPriority:
      config.exportPriority && config.exportPriority.size > 0
        ? Object.fromEntries(config.exportPriority)
        : undefined,
    optional: config.optional || undefined,
  };
}

function serializeInDeclaredOrder(
  entry: ModuleManifestEntry,
  stored: LoadedConfig,
): SerializedModuleConfig {
  const id = entry.manifest.source.id;
  if (id === undefined || !Object.hasOwn(stored.modules, id)) {
    return serializeModuleConfig(entry.config);
  }
  const declared = stored.modules[id];
  return {
    ...serializeModuleConfig(toModuleConfig(declared)),
    importOverrides:
      declared.importOverrides.length > 0
        ? declared.importOverrides
        : undefined,
    disabledExports: declared.disabledExports,
  };
}

function serializeBuildModuleEntries(
  entries: ModuleManifestEntry[],
  stored: LoadedConfig,
) {
  const modules: Record<string, BuildModuleEntry> = {};

  entries.forEach((entry) => {
    modules[entry.manifest.name] = {
      ...entry.manifest.serialize(),
      ...serializeInDeclaredOrder(entry, stored),
    };
  });

  return modules;
}

export function mapArtifactModuleEntries(
  artifact: BuildArtifact,
): ModuleManifestEntry[] {
  return Object.values(artifact.modules).map((entry) => {
    const importOverrides = mapArtifactImportOverrides(entry.importOverrides);
    return {
      manifest: ModuleManifest.fromBuildEntry(entry),
      config: {
        config: entry.config,
        importOverrides,
        disabledExports: new Set(entry.disabledExports ?? []),
        exportPriority: new Map(Object.entries(entry.exportPriority ?? {})),
        optional: entry.optional,
      },
    };
  });
}

function createMissingBuildError(projectFolder: string): CliError {
  const buildPath = path.relative(
    path.resolve(projectFolder),
    getBuildArtifactPath(projectFolder),
  );
  const messagePath =
    buildPath && buildPath.length > 0
      ? buildPath
      : ".antelope/build/build.json";
  return new CliError({
    title: `No build found at ${messagePath}`,
    fixes: [BUILD_MISSING_REBUILD_HINT],
  });
}

export async function readBuildArtifactOrThrow(
  projectFolder: string,
  fs: IFileSystem,
): Promise<BuildArtifact> {
  try {
    return await readBuildArtifact(projectFolder, fs);
  } catch {
    throw createMissingBuildError(projectFolder);
  }
}

export async function warnIfBuildIsStale(
  projectFolder: string,
  artifact: BuildArtifact,
  fs: NodeFileSystem,
): Promise<void> {
  try {
    const latestHash = await computeConfigHash(projectFolder, artifact.env, fs);
    if (latestHash !== artifact.configHash) {
      Logging.Warn(STALE_BUILD_WARNING);
    }
  } catch {
    Logging.Warn(STALE_BUILD_WARNING);
  }
}

export async function ensureBuildModulesExist(
  artifact: BuildArtifact,
  fs: NodeFileSystem,
): Promise<void> {
  const checks = Object.values(artifact.modules).map(async (entry) => {
    if (await fs.exists(entry.folder)) {
      return;
    }

    throw new Error(
      `Module '${entry.name}' not found at ${entry.folder}\n` +
        `The build artifact references files that no longer exist.\n` +
        `Run 'ajs project build' to rebuild.`,
    );
  });

  await Promise.all(checks);
}

/**
 * Writes `build.json` for the modules of `entries`. Their configuration and
 * the logging settings are those of {@link loadBuildConfig}, so the artifact
 * holds the `envOverrides` mapping and none of its values.
 */
export async function writeProjectBuildArtifact(
  normalizedConfig: NormalizedLoadedConfig,
  env: string,
  entries: ModuleManifestEntry[],
  fs: NodeFileSystem,
): Promise<void> {
  const stored = await loadBuildConfig(normalizedConfig.projectFolder, env, fs);
  const modules = serializeBuildModuleEntries(entries, stored);

  const artifact = createBuildArtifact({
    configHash: hashResolvedConfig(stored, env),
    env,
    config: {
      name: normalizedConfig.name,
      cacheFolder: normalizedConfig.cacheFolder,
      projectFolder: normalizedConfig.projectFolder,
      logging: stored.logging,
      envOverrides: stored.envOverrides,
    },
    modules,
  });

  await writeBuildArtifact(normalizedConfig.projectFolder, artifact, fs);
}

const loaderChannel = new Logging.Channel("loader");

/**
 * Report when a build artifact produced for one environment is being started
 * under a different runtime environment.
 */
export function logEnvironmentMismatch(
  startEnv: string,
  buildEnv: string,
): void {
  if (startEnv === buildEnv) {
    return;
  }
  loaderChannel.Info(
    `Starting build created for environment '${buildEnv}' with runtime env '${startEnv}'`,
  );
}
