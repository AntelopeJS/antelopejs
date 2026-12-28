import { Logging } from "@antelopejs/interface-core/logging";

import type { ManagedModule, ModuleManager } from "../modules";
import {
  type InterfaceRangeConflict,
  InterfaceResolutionError,
  UnresolvedInterfacesError,
} from "../output";
import {
  findUnresolvedInterfaces,
  type InterfaceConsumer,
  type InterfaceProvider,
  type InterfaceResolutionResult,
  type UnresolvedInterface,
} from "../resolution";
import { isString } from "../../utils";
import type { ModuleManifestEntry } from "./runtime-types";

const Logger = new Logging.Channel("loader");

interface PartitionedModuleEntries {
  required: ModuleManifestEntry[];
  optional: ModuleManifestEntry[];
}

/**
 * Splits the entries of a project into the ones a launch adds and starts as a
 * whole and the `optional: true` ones it adds one at a time afterwards.
 */
export function partitionModuleEntries(
  entries: ModuleManifestEntry[],
): PartitionedModuleEntries {
  return {
    required: entries.filter((entry) => !entry.config?.optional),
    optional: entries.filter((entry) => entry.config?.optional),
  };
}

async function discardCreatedModules(
  manager: ModuleManager,
  created: ManagedModule[],
): Promise<void> {
  await Promise.allSettled(created.map(({ module }) => module.destroy()));
  const ids = created.map(({ module }) => module.id);
  ids.forEach((id) => manager.unrequireModuleFiles(id));
  manager.discardModules(ids);
}

/**
 * Checks the interfaces of modules `LoadModule` just added, registers the
 * standalone ones nothing implements as a launch does, then constructs and
 * optionally starts the modules. An optional interface nothing implements is
 * not stubbed: a provider loaded later still serves the calls made on it.
 *
 * When any of that fails, the modules are destroyed and dropped again: a
 * module left behind would still count as a consumer of its interface
 * packages, and every later load would fail its checks. Their files leave the
 * require cache, so the next load of a module runs its code as it is then.
 */
export async function activateLoadedModules(
  manager: ModuleManager,
  created: ManagedModule[],
  autostart: boolean,
): Promise<void> {
  try {
    const { stubbed } = ensureInterfacesResolved(manager, created);
    registerStubs(
      manager,
      stubbed.filter(({ standalone }) => standalone),
    );
    await manager.constructModules(created);
    if (autostart) {
      await manager.startModules(created);
    }
  } catch (error) {
    await discardCreatedModules(manager, created);
    throw error;
  }
}

function collectInterfaceProviders(
  manager: ModuleManager,
): InterfaceProvider[] {
  return manager.getAllManagedModules().map(({ module, config }) => ({
    name: module.manifest.manifest.name,
    implements: module.manifest.implements ?? [],
    disabledExports: config.disabledExports,
  }));
}

function collectStaticPackages(manager: ModuleManager): string[] {
  const loadedIds = new Set(
    [...manager.getLoadedModules()].map(({ module }) => module.id),
  );
  return manager
    .getAllManagedModules()
    .filter(({ module }) => !loadedIds.has(module.id))
    .flatMap(({ module }) => [
      module.manifest.manifest.name,
      ...Object.keys(module.manifest.manifest.dependencies ?? {}),
    ])
    .filter(isString);
}

function toInterfaceConsumer({ module }: ManagedModule): InterfaceConsumer {
  return {
    id: module.id,
    folder: module.manifest.folder,
    dependencies: module.manifest.manifest.dependencies ?? {},
    optionalDependencies: module.manifest.manifest.optionalDependencies ?? {},
  };
}

function findInterfaces(
  manager: ModuleManager,
  consumers: Iterable<ManagedModule>,
): InterfaceResolutionResult {
  return findUnresolvedInterfaces(
    collectInterfaceProviders(manager),
    [...consumers].map(toInterfaceConsumer),
    collectStaticPackages(manager),
  );
}

function registerStubs(
  manager: ModuleManager,
  stubbed: UnresolvedInterface[],
): void {
  if (stubbed.length > 0) {
    manager.registerStubbedInterfaces(stubbed);
  }
}

/**
 * Checks that every interface `consumers` require is implemented by a module
 * the manager holds, them included, and tells which optional ones nothing
 * implements.
 *
 * @throws the "Unresolved interface dependencies" error naming each missing
 * interface and the module that requires it.
 */
function ensureInterfacesResolved(
  manager: ModuleManager,
  consumers: Iterable<ManagedModule>,
): InterfaceResolutionResult {
  const result = findInterfaces(manager, consumers);
  if (result.unresolved.length > 0) {
    throw new UnresolvedInterfacesError(
      result.unresolved,
      manager.unresolvedInterfacesFix,
    );
  }
  return result;
}

/**
 * Checks the interfaces of every loaded module at startup, and stubs the
 * optional ones nothing implements.
 */
export function ensureGraphIsValid(manager: ModuleManager): void {
  const { stubbed } = ensureInterfacesResolved(
    manager,
    manager.getLoadedModules(),
  );
  registerStubs(manager, stubbed);
}

/**
 * Plans the shared copy of every interface package the loaded modules use,
 * stubbing the optional ones nothing implements, without failing on a
 * required interface nothing implements.
 *
 * @returns the required interfaces nothing implements, which
 * {@link ensureGraphIsValid} fails a launch on.
 */
export function planInterfacePackages(
  manager: ModuleManager,
): UnresolvedInterface[] {
  const { stubbed, unresolved } = findInterfaces(
    manager,
    manager.getLoadedModules(),
  );
  registerStubs(manager, stubbed);
  return unresolved;
}

function rangeConflictError(
  rangeConflicts: InterfaceRangeConflict[],
): InterfaceResolutionError {
  return new InterfaceResolutionError({ rangeConflicts, preloadedCopies: [] });
}

/**
 * Adds one optional module and checks, from package.json files only, what
 * constructing it would check. A module that fails is dropped again and its
 * error is logged, as a launch runs on without it.
 */
async function checkOptionalModule(
  manager: ModuleManager,
  entry: ModuleManifestEntry,
): Promise<void> {
  let created: ManagedModule[] = [];
  try {
    created = manager.addModules([entry]);
    ensureInterfacesResolved(manager, created);
    const rangeConflicts = manager.findInterfaceRangeConflicts();
    if (rangeConflicts.length > 0) {
      throw rangeConflictError(rangeConflicts);
    }
  } catch (error) {
    await discardCreatedModules(manager, created);
    Logger.Warn(
      `Optional module ${entry.manifest.name} would fail to start; a launch runs without it.`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Adds the entries of a project to `manager` in the order a launch does, and
 * checks from package.json files only that the shared copy of each interface
 * package satisfies the range every module declares for it. The required
 * modules are checked together and decide the result. Each optional module is
 * then added on its own, and one that would fail is dropped with a warning,
 * since a launch runs without it.
 *
 * @param planRequired plans the interface packages of the required modules.
 * @returns the range conflicts among the required modules, none when the
 * check passes.
 */
export async function findEntryRangeConflicts(
  manager: ModuleManager,
  entries: ModuleManifestEntry[],
  planRequired: (manager: ModuleManager) => void,
): Promise<InterfaceRangeConflict[]> {
  const { required, optional } = partitionModuleEntries(entries);
  manager.addModules(required);
  planRequired(manager);
  const rangeConflicts = manager.findInterfaceRangeConflicts();
  if (rangeConflicts.length > 0) {
    return rangeConflicts;
  }
  for (const entry of optional) {
    await checkOptionalModule(manager, entry);
  }
  return [];
}

/**
 * Throws the {@link InterfaceResolutionError} the modules would otherwise
 * throw when constructed.
 *
 * @throws InterfaceResolutionError when `rangeConflicts` is not empty.
 */
export function ensureNoRangeConflicts(
  rangeConflicts: InterfaceRangeConflict[],
): void {
  if (rangeConflicts.length > 0) {
    throw rangeConflictError(rangeConflicts);
  }
}
