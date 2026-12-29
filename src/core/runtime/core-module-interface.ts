import * as coreInterfaceBeta from "@antelopejs/interface-core";
import type {
  ModuleSource,
  ModuleSourceLocal,
} from "@antelopejs/interface-core/config";
import { runAsCapturedCaller } from "@antelopejs/interface-core/internal";
import { Logging } from "@antelopejs/interface-core/logging";
import * as moduleInterfaceBeta from "@antelopejs/interface-core/modules";
import path from "node:path";

import { ModuleState } from "../../types";
import type { ModuleDeclarationChanges } from "../config";
import {
  listModuleDeclarations,
  readExportPriority,
  removeModuleDeclaration,
  saveModuleDeclaration,
} from "../config";
import type {
  InterfaceConnectionRef,
  ModuleConfig,
  ModuleManager,
} from "../modules";
import { ModuleManifest } from "../modules";
import { buildModuleOverrides, listModuleOverrides } from "./module-config";
import { activateLoadedModules } from "./module-interfaces";
import { reloadWatchedModule, replaceInTurn } from "./module-reloading";
import type { LoaderContextProvider, ModuleOverrideMap } from "./runtime-types";
import { RunningRuntimes } from "./running-runtimes";
import { reloadHolds } from "./watch/reload-holds";

const Logger = new Logging.Channel("loader");

function mapImportOverrides(
  overrides?: Record<string, string[]>,
): ModuleOverrideMap {
  const mapped: ModuleOverrideMap = new Map();
  if (!overrides) {
    return mapped;
  }

  for (const [interfaceName, modules] of Object.entries(overrides)) {
    const overrideEntries = modules.map((module): InterfaceConnectionRef => ({
      module,
    }));
    mapped.set(interfaceName, overrideEntries);
  }

  return mapped;
}

function exportImportOverrides(overrides?: ModuleOverrideMap) {
  const result: Record<string, string[]> = {};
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
 *
 * A generation whose `stop` throws is replaced once its `destroy` ran, with
 * the error logged, so that the fix of that `stop` can be loaded.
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
    try {
      await previous.module.stop();
    } catch (error) {
      Logger.Error(`Module ${manifest.name} failed to stop`, error);
    }
    try {
      await previous.module.destroy();
    } catch (error) {
      if (previous.module.state !== ModuleState.Loaded) {
        throw error;
      }
    }
    manager.unrequireModuleFiles(manifest.name);
  }
}

interface CoreRuntime {
  manager: ModuleManager;
  loadContext: LoaderContextProvider;
  onModulesRead?: (manifests: ModuleManifest[]) => Promise<void>;
}

const runtimes = new RunningRuntimes<CoreRuntime>();

async function getModuleInfo(
  { manager }: CoreRuntime,
  moduleId: string,
): Promise<moduleInterfaceBeta.ModuleInfo> {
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
    status: `${entry.module.state}`,
  };
}

/**
 * Adds the runtime of `manager` to those the core module functions answer
 * for. They are attached outside any module context, so that each runs in its
 * caller's: that context names the runtime to answer for, and the module
 * generation a hold belongs to.
 */
export function registerCoreModuleInterface(
  manager: ModuleManager,
  loadContext: LoaderContextProvider,
  onModulesRead?: (manifests: ModuleManifest[]) => Promise<void>,
): void {
  runtimes.add({ manager, loadContext, onModulesRead });
  runAsCapturedCaller(undefined, () =>
    coreInterfaceBeta.ImplementInterface(moduleInterfaceBeta, {
      HoldReloads: async () =>
        reloadHolds.take(moduleInterfaceBeta.GetModuleContext()?.module),
      ReleaseReloads: async (holdId: string) => reloadHolds.release(holdId),
      ListModules: runtimes.answer(async ({ manager }) =>
        manager.listModules(),
      ),
      GetModuleInfo: runtimes.answer(getModuleInfo),
      LoadModule: runtimes.answer(
        async (
          { manager, loadContext, onModulesRead },
          moduleId: string,
          declaration: moduleInterfaceBeta.ModuleDefinition,
          autostart: boolean = false,
        ) => {
          const source = toModuleSource(declaration.source);
          const moduleConfig: ModuleConfig = {
            config: declaration.config,
            disabledExports: new Set(declaration.disabledExports ?? []),
            importOverrides: declaration.connections
              ? buildModuleOverrides(declaration.connections)
              : mapImportOverrides(declaration.importOverrides),
            exportPriority: new Map(
              Object.entries(
                readExportPriority(moduleId, declaration.exportPriority ?? {}),
              ),
            ),
          };
          return replaceInTurn(manager, moduleId, async () => {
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
          });
        },
      ),
      StartModule: runtimes.answer(async ({ manager }, moduleId: string) => {
        const entry = manager.getModuleEntry(moduleId);
        if (entry) {
          await manager.startModules([entry]);
        }
      }),
      StopModule: runtimes.answer(async ({ manager }, moduleId: string) => {
        await manager.getModule(moduleId)?.stop();
      }),
      DestroyModule: runtimes.answer(async ({ manager }, moduleId: string) => {
        await manager.getModule(moduleId)?.destroy();
      }),
      ListModuleDeclarations: runtimes.answer(async ({ loadContext }) =>
        listModuleDeclarations((await loadContext()).projectFolder),
      ),
      SaveModuleDeclaration: runtimes.answer(
        async (
          { loadContext },
          moduleId: string,
          changes: ModuleDeclarationChanges,
        ) =>
          saveModuleDeclaration(
            (await loadContext()).projectFolder,
            moduleId,
            changes,
          ),
      ),
      RemoveModuleDeclaration: runtimes.answer(
        async ({ loadContext }, moduleId: string) =>
          removeModuleDeclaration(
            (await loadContext()).projectFolder,
            moduleId,
          ),
      ),
      ReloadModule: runtimes.answer(
        async ({ manager, loadContext }, moduleId: string) => {
          await reloadWatchedModule(manager, moduleId, await loadContext());
        },
      ),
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
