import type {
  ModuleSource,
  ModuleSourceLocal,
} from "@antelopejs/interface-core/config";
import path from "node:path";

import { resolvePackage } from "../../utils";
import { NodeFileSystem } from "../filesystem";
import { INSTANCES_FOLDER, ModuleManifest } from "../modules";
import type { ModuleManifestEntry, ProjectPreparer } from "../runtime";
import {
  buildModuleOverrides,
  createLoaderContext,
  memoizeLoaderContext,
} from "../runtime";
import type { EmbeddedModuleConfig, EmbeddedRuntimeOptions } from "./types";

export const HOST_MODULE_ID = "__antelope_host__";
const HOST_MODULE_VERSION = "0.0.0";

const HOST_FOLDER_SEGMENTS = [".antelope", "host"];
const HOST_MODULE_ENTRY = path.join(__dirname, "host-module");
const EMBEDDED_CACHE_SEGMENTS = [".antelope", "embedded-cache"];
const HOST_DEPENDENCY_RANGE = "latest";
const UNRESOLVED_INTERFACES_FIX =
  "Add a module that provides the interface to the 'modules' map of createRuntime().";
const MISSING_PACKAGE_FIX =
  "Add it to the dependencies of the host application and install them, or install the dependencies of the module if it is a local one.";

function getHostModuleFolder(projectFolder: string): string {
  return path.join(projectFolder, ...HOST_FOLDER_SEGMENTS);
}

function resolveModuleFolder(name: string, projectFolder: string): string {
  const resolved = resolvePackage(name, projectFolder);
  if (!resolved) {
    throw new Error(
      `Embedded module '${name}' could not be resolved from '${projectFolder}'. Install it as a dependency of the host application.`,
    );
  }
  return resolved.realRoot;
}

function getModuleFolder(
  name: string,
  moduleConfig: EmbeddedModuleConfig,
  projectFolder: string,
): string {
  if (!moduleConfig.path) {
    return resolveModuleFolder(name, projectFolder);
  }
  return path.resolve(projectFolder, moduleConfig.path);
}

function buildEntryConfig(
  moduleConfig: EmbeddedModuleConfig,
): ModuleManifestEntry["config"] {
  return {
    config: moduleConfig.config,
    importOverrides: buildModuleOverrides(moduleConfig.importOverrides),
    disabledExports: new Set(moduleConfig.disabledExports ?? []),
    exportPriority: new Map(Object.entries(moduleConfig.exportPriority ?? {})),
  };
}

function createHostEntry(
  projectFolder: string,
  options: EmbeddedRuntimeOptions,
): ModuleManifestEntry {
  const folder = getHostModuleFolder(projectFolder);
  const source: ModuleSource = { type: "local", id: HOST_MODULE_ID };
  const provides = options.provides ?? [];
  const declared = [...new Set([...(options.uses ?? []), ...provides])];
  const dependencies = Object.fromEntries(
    declared.map((interfacePackage) => [
      interfacePackage,
      HOST_DEPENDENCY_RANGE,
    ]),
  );

  const manifest = ModuleManifest.fromBuildEntry({
    folder,
    source,
    name: HOST_MODULE_ID,
    version: HOST_MODULE_VERSION,
    main: HOST_MODULE_ENTRY,
    manifest: {
      name: HOST_MODULE_ID,
      version: HOST_MODULE_VERSION,
      dependencies,
      antelopeJs: { implements: provides },
    },
    implements: provides,
    baseUrl: folder,
    paths: [],
  });

  return { manifest, config: buildEntryConfig({}) };
}

async function createEmbeddedEntries(
  options: EmbeddedRuntimeOptions,
  projectFolder: string,
  fs: NodeFileSystem,
): Promise<ModuleManifestEntry[]> {
  const modules = Object.entries(options.modules ?? {});
  const entries = await Promise.all(
    modules.map(async ([name, moduleConfig]) => {
      const folder = getModuleFolder(name, moduleConfig, projectFolder);
      const source: ModuleSourceLocal = {
        type: "local",
        id: name,
        path: folder,
      };
      const manifest = await ModuleManifest.create(folder, source, name, fs);
      return { manifest, config: buildEntryConfig(moduleConfig) };
    }),
  );

  return [...entries, createHostEntry(projectFolder, options)];
}

export function prepareEmbedded(
  options: EmbeddedRuntimeOptions,
  projectFolder: string,
): ProjectPreparer {
  return async () => {
    const fs = new NodeFileSystem();
    const cacheFolder = path.join(projectFolder, ...EMBEDDED_CACHE_SEGMENTS);
    return {
      fs,
      dev: options.dev ?? false,
      logging: options.logging,
      loadContext: memoizeLoaderContext(() =>
        createLoaderContext(
          { projectFolder, cacheFolder, moduleLocks: "replay" },
          fs,
        ),
      ),
      verify: async () => {},
      createEntries: () => createEmbeddedEntries(options, projectFolder, fs),
      instanceRoot: path.join(cacheFolder, INSTANCES_FOLDER),
      readHashes: new Map(),
      moduleSignatures: new Map(),
      unresolvedInterfacesFix: UNRESOLVED_INTERFACES_FIX,
      missingPackageFix: MISSING_PACKAGE_FIX,
    };
  };
}
