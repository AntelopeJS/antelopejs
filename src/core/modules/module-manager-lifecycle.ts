import { ModuleState } from "../../types";
import { clearPathResolutionCache } from "../../utils";
import { clearStubInterfaceWarnings, orderComponents } from "../resolution";
import {
  announceModulesStopping,
  beginModulesStart,
} from "./lifecycle-signals";
import { Module } from "./module";
import { collectRejectedErrors, unpackErrors } from "./module-errors";
import { evictInterfacePackageCopies } from "./module-manager-cache";
import {
  type ManagedModule,
  type ManagerContext,
  type ModuleOperation,
  type ModuleOperationResults,
} from "./module-manager-context";
import { Logger } from "./module-manager-logger";

const MS_PER_SECOND = 1000;

const START_SLOW_WARNING_MS = 10 * MS_PER_SECOND;

/**
 * `start()` means "ready to serve", and the HTTP gate stays closed until every
 * module has started: one module that never settles would hold the whole
 * project in 503 with nothing in the logs to say why.
 */
const START_TIMEOUT_MS = 120 * MS_PER_SECOND;

const DESTROY_TIMEOUT_MS = 10 * MS_PER_SECOND;

/**
 * Half of the default 10 s shutdown timeout (`DEFAULT_SHUTDOWN_TIMEOUT_MS`),
 * which leaves the other half to stop and destroy the modules.
 */
const DRAIN_TIMEOUT_MS = 5 * MS_PER_SECOND;

/**
 * Starts a module, warning once it is slow and failing it once it is late.
 * The module's own `start` keeps running: its lifecycle queue holds any later
 * transition until it settles.
 */
function startWithinDeadline(module: Module): Promise<void> {
  const timers: NodeJS.Timeout[] = [];
  const deadline = new Promise<never>((_, reject) => {
    timers.push(
      setTimeout(() => {
        Logger.Warn(
          `Module '${module.id}' is still starting after ${START_SLOW_WARNING_MS / MS_PER_SECOND} s`,
        );
      }, START_SLOW_WARNING_MS),
      setTimeout(() => {
        const late = new Error(
          `Module '${module.id}' did not start within ${START_TIMEOUT_MS / MS_PER_SECOND} s`,
        );
        Logger.Error(late.message);
        reject(late);
      }, START_TIMEOUT_MS),
    );
  });
  return Promise.race([module.start(), deadline]).finally(() => {
    timers.forEach(clearTimeout);
  });
}

/**
 * Runs every module's `drain` at once, and returns once they all settled or
 * `DRAIN_TIMEOUT_MS` passed. It logs each drain that fails, warns at the
 * deadline about the modules still draining, and never throws, so the stop
 * that follows always runs.
 */
async function drainModules(modules: ManagedModule[]): Promise<void> {
  const draining = new Set(modules.map(({ module }) => module));
  const drains = Promise.all(
    modules.map(async ({ module }) => {
      try {
        await module.drain();
      } catch (error) {
        Logger.Error(`Module '${module.id}' failed to drain`, error);
      } finally {
        draining.delete(module);
      }
    }),
  );
  const timers: NodeJS.Timeout[] = [];
  const deadline = new Promise<void>((resolve) => {
    timers.push(
      setTimeout(() => {
        const late = [...draining].map(({ id }) => `'${id}'`).join(", ");
        Logger.Warn(
          `Stopping the modules although ${late} did not drain within ${DRAIN_TIMEOUT_MS / MS_PER_SECOND} s`,
        );
        resolve();
      }, DRAIN_TIMEOUT_MS),
    );
  });
  await Promise.race([drains, deadline]).finally(() => {
    timers.forEach(clearTimeout);
  });
}

export function destroyWithinDeadline(module: Module): Promise<void> {
  const timers: NodeJS.Timeout[] = [];
  const deadline = new Promise<never>((_, reject) => {
    timers.push(
      setTimeout(() => {
        reject(
          new Error(
            `Module '${module.id}' did not stop within ${DESTROY_TIMEOUT_MS / MS_PER_SECOND} s`,
          ),
        );
      }, DESTROY_TIMEOUT_MS),
    );
  });
  return Promise.race([module.destroy(), deadline]).finally(() => {
    timers.forEach(clearTimeout);
  });
}

export async function runModuleOperations(
  modules: ManagedModule[],
  operation: ModuleOperation,
): Promise<unknown[]> {
  return (await runTrackedModuleOperations(modules, operation)).errors;
}

async function runTrackedModuleOperations(
  modules: ManagedModule[],
  operation: ModuleOperation,
): Promise<ModuleOperationResults> {
  const errors: unknown[] = [];
  const failed: ManagedModule[] = [];
  for (const entry of modules) {
    try {
      await operation(entry.module);
    } catch (error) {
      errors.push(...unpackErrors(error));
      failed.push(entry);
    }
  }
  return { errors, failed };
}

export async function startAll(this: ManagerContext): Promise<void> {
  try {
    await this.startModules([...this.loaded.values()]);
  } catch (error) {
    let cleanupErrors: unknown[] = [];
    try {
      await this.destroyAll();
    } catch (cleanupError) {
      cleanupErrors = unpackErrors(cleanupError);
    }
    throw new AggregateError(
      [...unpackErrors(error), ...cleanupErrors],
      "Failed to start modules",
    );
  }
}

export async function startModules(
  this: ManagerContext,
  modules: ManagedModule[],
): Promise<void> {
  if (this.closed) {
    return;
  }
  modules.forEach(({ module }) => {
    this.trackModuleStart(module.id);
  });
  const announceModulesStarted = beginModulesStart(this.resolverDetour);
  const results = await Promise.allSettled(
    modules.map(({ module }) => startWithinDeadline(module)),
  );
  const errors = collectRejectedErrors(results);
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to start modules");
  }
  announceModulesStarted();
}

/**
 * Closes the manager, then waits for the constructs already under way, so
 * the shutdown finds every module they construct, then drains the modules.
 * The first call closes it, and every call returns that same close.
 */
function closeManager(context: ManagerContext): Promise<void> {
  context.closing ??= (async () => {
    await Promise.allSettled(context.constructing);
    await drainModules(context.getReverseLifecycleModules());
  })();
  return context.closing;
}

export async function stopAll(this: ManagerContext): Promise<void> {
  announceModulesStopping(this.resolverDetour);
  await closeManager(this);
  const modules = this.getReverseLifecycleModules();
  const errors = await runModuleOperations(modules, (module) => module.stop());
  this.startupOrder = [];
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to stop modules");
  }
}

export async function destroyAll(this: ManagerContext): Promise<void> {
  announceModulesStopping(this.resolverDetour);
  await closeManager(this);
  const modules = this.getReverseLifecycleModules();
  const results = await runTrackedModuleOperations(
    modules,
    destroyWithinDeadline,
  );
  this.pendingCleanup = results.failed.filter(
    ({ module }) => module.state !== ModuleState.Loaded,
  );
  clearPathResolutionCache();
  this.evictModuleFiles(this.loaded.keys(), false);
  evictInterfacePackageCopies(
    this.interfacePackagePlans,
    this.resolver.instances,
  );
  this.isolation.releaseAll();
  this.resolver.releaseInstances();
  const errors = [...results.errors, ...this.clearManagedState()];
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to destroy modules");
  }
}

export function getReverseLifecycleModules(
  this: ManagerContext,
): ManagedModule[] {
  const orderedIds = [...this.startupOrder].reverse();
  const seen = new Set(orderedIds);
  for (const id of [...this.loaded.keys()].reverse()) {
    if (!seen.has(id)) {
      orderedIds.push(id);
    }
  }
  const loadedModules = orderedIds.flatMap((id) => {
    const entry = this.loaded.get(id);
    return entry ? [entry] : [];
  });
  const loadedInstances = new Set(loadedModules.map(({ module }) => module));
  return consumersBeforeProviders(
    [
      ...loadedModules,
      ...this.pendingCleanup.filter(
        ({ module }) => !loadedInstances.has(module),
      ),
    ],
    this.bindingGraph?.edges ?? new Map(),
  );
}

interface StopGroup {
  entries: ManagedModule[];
  /** Position of the group's first entry in the given order. */
  first: number;
  providers: Set<StopGroup>;
  /** Groups still to stop that are bound to this one. */
  consumers: number;
}

/**
 * Reorders `entries` so that each module comes before every provider it is
 * bound to, keeping the given order between modules the bindings do not
 * order. The modules of a binding cycle come out together, in their given
 * order, after every module bound to one of them.
 */
function consumersBeforeProviders(
  entries: readonly ManagedModule[],
  edges: ReadonlyMap<string, ReadonlySet<string>>,
): ManagedModule[] {
  const ids = [...new Set(entries.map(({ module }) => module.id))];
  const groupOf = new Map<string, StopGroup>();
  for (const component of orderComponents(ids, edges)) {
    const members = new Set(component);
    const isMember = ({ module }: ManagedModule) => members.has(module.id);
    const group: StopGroup = {
      entries: entries.filter(isMember),
      first: Math.min(
        ...entries.flatMap((entry, index) => (isMember(entry) ? [index] : [])),
      ),
      providers: new Set(),
      consumers: 0,
    };
    component.forEach((id) => groupOf.set(id, group));
  }
  for (const [consumerId, group] of groupOf) {
    for (const providerId of edges.get(consumerId) ?? []) {
      const provider = groupOf.get(providerId);
      if (provider && provider !== group && !group.providers.has(provider)) {
        group.providers.add(provider);
        provider.consumers += 1;
      }
    }
  }
  const ready = [...new Set(groupOf.values())].filter(
    ({ consumers }) => consumers === 0,
  );
  const ordered: ManagedModule[] = [];
  while (ready.length > 0) {
    const next = ready.reduce(
      (best, group, index) => (group.first < ready[best].first ? index : best),
      0,
    );
    const [group] = ready.splice(next, 1);
    ordered.push(...group.entries);
    for (const provider of group.providers) {
      provider.consumers -= 1;
      if (provider.consumers === 0) {
        ready.push(provider);
      }
    }
  }
  return ordered;
}

export function clearManagedState(this: ManagerContext): unknown[] {
  this.loaded.clear();
  this.staticModules.length = 0;
  this.registry.clear();
  this.resolvedAssociations.clear();
  this.resolver.moduleByFolder.clear();
  this.resolver.modulesById.clear();
  this.resolver.interfacePackages.clear();
  this.resolver.interfacePackageEntries.clear();
  this.resolver.interfacePackageResolveFrom.clear();
  this.resolver.lifecycleInterfacePackages.clear();
  this.interfacePackagePlans.clear();
  this.startupOrder = [];
  return this.releaseRuntimeState();
}

export function releaseRuntimeState(this: ManagerContext): unknown[] {
  const errors: unknown[] = [];
  this.configVars.clear();
  this.stubbedInterfacePackages.clear();
  this.resolver.stubbedInterfacePackages.clear();
  clearStubInterfaceWarnings();
  this.moduleTracker.clear();
  this.interfaceRegistry.clear();
  try {
    this.resolverDetour.detach();
  } catch (error) {
    errors.push(error);
  }
  return errors;
}

export function trackModuleStart(this: ManagerContext, moduleId: string): void {
  this.startupOrder = this.startupOrder.filter((id) => id !== moduleId);
  this.startupOrder.push(moduleId);
}
