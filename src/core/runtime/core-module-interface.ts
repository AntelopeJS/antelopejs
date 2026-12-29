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
import type { ModuleConfig, ModuleManager } from "../modules";
import { ModuleManifest } from "../modules";
import { buildModuleOverrides, listModuleOverrides } from "./module-config";
import { activateLoadedModules } from "./module-interfaces";
import {
  reloadLoadedModuleFromSource,
  replaceInTurn,
} from "./module-reloading";
import type {
  LoaderContextProvider,
  ModuleOverrideMap,
  ModuleOverrideRef,
} from "./runtime-types";
import { reloadHolds } from "./watch/reload-holds";

const Logger = new Logging.Channel("loader");
const CORE_MODULE_ID = "antelopejs";

const MODULE_STATUS_MAP = new Map<
  string,
  moduleInterfaceBeta.ModuleInfo["status"]
>([
  ["loaded", "loaded"],
  ["constructed", "constructed"],
  ["active", "active"],
]);

function mapImportOverrides(
  overrides?: Record<string, string[]>,
): ModuleOverrideMap {
  const mapped: ModuleOverrideMap = new Map();
  if (!overrides) {
    return mapped;
  }

  for (const [interfaceName, modules] of Object.entries(overrides)) {
    const overrideEntries = modules.map((module): ModuleOverrideRef => ({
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

/** The runtimes of the process, the last one started first. */
let runtimes: CoreRuntime[] = [];

function isDestroyed({ manager }: CoreRuntime): boolean {
  return manager.closing !== undefined && manager.listModules().length === 0;
}

/**
 * The runtime that holds the module whose work is running. A caller that no
 * runtime holds, such as host code, gets the last runtime started, and one
 * that is stopping only when no other runs.
 */
function callingRuntime(): CoreRuntime {
  const running = runtimes.find(({ manager }) => !manager.closing);
  const caller = moduleInterfaceBeta.GetModuleContext();
  if (!caller) {
    return running ?? runtimes[0];
  }
  const holders = runtimes.filter(({ manager }) =>
    manager.getModule(caller.module),
  );
  return (
    holders.find(
      ({ manager }) =>
        manager.getModule(caller.module)?.contextOwner === caller.owner,
    ) ??
    holders.find(({ manager }) => !manager.closing) ??
    running ??
    runtimes[0]
  );
}

/** Runs `answer` in the core's context, with the runtime of its caller. */
function inCallingRuntime<Args extends unknown[], Result>(
  answer: (runtime: CoreRuntime, ...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => {
    const runtime = callingRuntime();
    return moduleInterfaceBeta.RunWithModuleContext(
      { module: CORE_MODULE_ID },
      () => answer(runtime, ...args),
    );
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
  runtimes = [
    { manager, loadContext, onModulesRead },
    ...runtimes.filter((runtime) => !isDestroyed(runtime)),
  ];
  runAsCapturedCaller(undefined, () =>
    coreInterfaceBeta.ImplementInterface(moduleInterfaceBeta, {
      HoldReloads: async () =>
        reloadHolds.take(moduleInterfaceBeta.GetModuleContext()?.module),
      ReleaseReloads: async (holdId: string) => reloadHolds.release(holdId),
      ListModules: inCallingRuntime(async ({ manager }) =>
        manager.listModules(),
      ),
      GetModuleInfo: inCallingRuntime(async ({ manager }, moduleId: string) => {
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
      }),
      LoadModule: inCallingRuntime(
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
      StartModule: inCallingRuntime(async ({ manager }, moduleId: string) => {
        const entry = manager.getModuleEntry(moduleId);
        if (entry) {
          await manager.startModules([entry]);
        }
      }),
      StopModule: inCallingRuntime(async ({ manager }, moduleId: string) => {
        await manager.getModule(moduleId)?.stop();
      }),
      DestroyModule: inCallingRuntime(async ({ manager }, moduleId: string) => {
        await manager.getModule(moduleId)?.destroy();
      }),
      ListModuleDeclarations: inCallingRuntime(async ({ loadContext }) =>
        listModuleDeclarations((await loadContext()).projectFolder),
      ),
      SaveModuleDeclaration: inCallingRuntime(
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
      RemoveModuleDeclaration: inCallingRuntime(
        async ({ loadContext }, moduleId: string) =>
          removeModuleDeclaration(
            (await loadContext()).projectFolder,
            moduleId,
          ),
      ),
      ReloadModule: inCallingRuntime(
        async ({ manager, loadContext }, moduleId: string) => {
          await reloadLoadedModuleFromSource(
            manager,
            await loadContext(),
            moduleId,
          );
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
