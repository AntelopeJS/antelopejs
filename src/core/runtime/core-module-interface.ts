import * as coreInterfaceBeta from "@antelopejs/interface-core";
import type {
  ImportOverride,
  ModuleSource,
  ModuleSourceLocal,
} from "@antelopejs/interface-core/config";
import * as moduleInterfaceBeta from "@antelopejs/interface-core/modules";
import path from "node:path";

import type { ModuleDeclarationChanges } from "../config";
import {
  listModuleDeclarations,
  readExportPriority,
  removeModuleDeclaration,
  saveModuleDeclaration,
} from "../config";
import type { ModuleConfig, ModuleManager } from "../modules";
import { ModuleManifest } from "../modules";
import { buildModuleOverrides, listModuleOverrides } from "./module-config";
import { activateLoadedModules } from "./module-interfaces";
import { reloadLoadedModuleFromSource } from "./module-reloading";
import type {
  LoaderContextProvider,
  ModuleOverrideMap,
  ModuleOverrideRef,
} from "./runtime-types";
import { reloadHolds } from "./watch/reload-holds";

const CORE_MODULE_ID = "antelopejs";

const MODULE_STATUS_MAP = new Map<
  string,
  moduleInterfaceBeta.ModuleInfo["status"]
>([
  ["loaded", "loaded"],
  ["constructed", "constructed"],
  ["active", "active"],
]);

type ProviderMap = Record<string, string[]>;

/** A module definition whose overrides may be the list a start reads. */
interface LoadableDefinition extends Omit<
  moduleInterfaceBeta.ModuleDefinition,
  "importOverrides"
> {
  importOverrides?: ProviderMap | ImportOverride[];
  exportPriority?: Record<string, number>;
}

function mapImportOverrides(
  overrides?: ProviderMap | ImportOverride[],
): ModuleOverrideMap {
  if (!overrides || Array.isArray(overrides)) {
    return buildModuleOverrides(overrides);
  }

  const mapped: ModuleOverrideMap = new Map();
  for (const [interfaceName, modules] of Object.entries(overrides)) {
    const overrideEntries = modules.map((module): ModuleOverrideRef => ({
      module,
    }));
    mapped.set(interfaceName, overrideEntries);
  }

  return mapped;
}

function exportImportOverrides(overrides?: ModuleOverrideMap) {
  const result: ProviderMap = {};
  if (!overrides) {
    return result;
  }

  for (const [interfaceName, modules] of overrides.entries()) {
    result[interfaceName] = modules.flatMap((entry) =>
      entry.module === undefined ? [] : [entry.module],
    );
  }

  return result;
}

function getModuleStatus(module: {
  state: string;
}): moduleInterfaceBeta.ModuleInfo["status"] {
  return MODULE_STATUS_MAP.get(module.state) ?? "unknown";
}

type BetaModuleSource = moduleInterfaceBeta.ModuleDefinition["source"];

function isSupportedSource(
  source: BetaModuleSource,
): source is BetaModuleSource & ModuleSource {
  const type = source?.type;
  return (
    type === "local" ||
    type === "git" ||
    type === "package" ||
    type === "local-folder"
  );
}

function toModuleSource(source: BetaModuleSource): ModuleSource {
  if (!isSupportedSource(source)) {
    throw new Error(`Unsupported module source type: ${String(source?.type)}`);
  }
  return source;
}

/**
 * Takes down the running generation of every module `manifests` replaces, so
 * `LoadModule` on an id that is already loaded behaves like a reload. Without
 * this the replacement is required from the files the previous generation
 * left in the require cache, whose interface calls are bound to its
 * now-invalidated context: its `construct` fails with
 * `ModuleContextInvalidatedError`.
 */
async function retireReplacedModules(
  manager: ModuleManager,
  manifests: ModuleManifest[],
): Promise<void> {
  for (const manifest of manifests) {
    const previous = manager.getLoadedModuleEntry(manifest.name);
    if (!previous) {
      continue;
    }
    await previous.module.stop();
    await previous.module.destroy();
    manager.unrequireModuleFiles(manifest.name);
  }
}

/**
 * Implements the hold functions outside any module context, so that each runs
 * in its caller's: the hold belongs to the module generation that took it.
 */
function registerReloadHolds(): void {
  coreInterfaceBeta.ImplementInterface(
    {
      HoldReloads: moduleInterfaceBeta.HoldReloads,
      ReleaseReloads: moduleInterfaceBeta.ReleaseReloads,
    },
    {
      HoldReloads: async () =>
        reloadHolds.take(moduleInterfaceBeta.GetModuleContext()?.module),
      ReleaseReloads: async (holdId: string) => reloadHolds.release(holdId),
    },
  );
}

export function registerCoreModuleInterface(
  manager: ModuleManager,
  loadContext: LoaderContextProvider,
  onModulesRead?: (manifests: ModuleManifest[]) => Promise<void>,
): void {
  const { HoldReloads, ReleaseReloads, ...moduleFunctions } =
    moduleInterfaceBeta;
  registerReloadHolds();
  moduleInterfaceBeta.RunWithModuleContext({ module: CORE_MODULE_ID }, () =>
    coreInterfaceBeta.ImplementInterface(moduleFunctions, {
      ListModules: async () => manager.listModules(),
      GetModuleInfo: async (moduleId: string) => {
        const entry = manager.getModuleEntry(moduleId);
        if (!entry) {
          throw new Error(`Module not found: ${moduleId}`);
        }

        return {
          source: entry.module.manifest.source,
          config: entry.config.config,
          disabledExports: [...(entry.config.disabledExports ?? new Set())],
          importOverrides: exportImportOverrides(entry.config.importOverrides),
          connections: listModuleOverrides(entry.config.importOverrides),
          exportPriority: Object.fromEntries(entry.config.exportPriority ?? []),
          localPath: entry.module.manifest.folder,
          status: getModuleStatus(entry.module),
        };
      },
      LoadModule: async (
        moduleId: string,
        declaration: LoadableDefinition,
        autostart = false,
      ) => {
        const source = toModuleSource(declaration.source);
        const moduleConfig: ModuleConfig = {
          config: declaration.config,
          disabledExports: new Set(declaration.disabledExports ?? []),
          importOverrides: mapImportOverrides(declaration.importOverrides),
          exportPriority: new Map(
            Object.entries(
              readExportPriority(moduleId, declaration.exportPriority ?? {}),
            ),
          ),
        };
        const loaderContext = await loadContext();
        const manifests = await loaderContext.registry.load(
          loaderContext.projectFolder,
          loaderContext.cache,
          {
            ...source,
            id: moduleId,
          },
        );

        await retireReplacedModules(manager, manifests);
        await onModulesRead?.(manifests);

        const created = manager.addModules(
          manifests.map((manifest) => ({ manifest, config: moduleConfig })),
        );
        await activateLoadedModules(manager, created, autostart);
        return created.map(({ module }) => module.id);
      },
      StartModule: async (moduleId: string) => {
        const entry = manager.getModuleEntry(moduleId);
        if (entry) {
          await manager.startModules([entry]);
        }
      },
      StopModule: async (moduleId: string) => {
        await manager.getModule(moduleId)?.stop();
      },
      DestroyModule: async (moduleId: string) => {
        await manager.getModule(moduleId)?.destroy();
      },
      ListModuleDeclarations: async () =>
        listModuleDeclarations((await loadContext()).projectFolder),
      SaveModuleDeclaration: async (
        moduleId: string,
        changes: ModuleDeclarationChanges,
      ) =>
        saveModuleDeclaration(
          (await loadContext()).projectFolder,
          moduleId,
          changes,
        ),
      RemoveModuleDeclaration: async (moduleId: string) =>
        removeModuleDeclaration((await loadContext()).projectFolder, moduleId),
      ReloadModule: async (moduleId: string) => {
        await reloadLoadedModuleFromSource(
          manager,
          await loadContext(),
          moduleId,
        );
      },
    }),
  );
}

export async function registerCoreInterfaces(
  manager: ModuleManager,
): Promise<ModuleManifest> {
  const coreFolder = path.resolve(path.join(__dirname, "..", "..", ".."));
  const coreSource: ModuleSourceLocal = { type: "local", path: coreFolder };
  const coreManifest = await ModuleManifest.create(
    coreFolder,
    coreSource,
    "antelopejs",
  );
  manager.addStaticModule({ manifest: coreManifest });
  return coreManifest;
}
