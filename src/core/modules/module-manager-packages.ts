import { compare, valid, validRange } from "semver";

import { ModuleState } from "../../types";
import {
  createLoadedFileLookup,
  type ResolvedPackage,
  resolvePackage,
  resolvePackageAtRoot,
} from "../../utils";
import { satisfiesRange } from "../../version-ranges";
import {
  type InterfaceRangeConflict,
  InterfaceResolutionError,
  type PreloadedInterfaceCopy,
} from "../output";
import type { UnresolvedInterface } from "../resolution";
import {
  compareModuleIds,
  logStubInterfaceWarningOnce,
  neutralizeInterfacePackage,
} from "../resolution";
import { type InterfaceBump, listBumps } from "./interface-bumps";
import { Module } from "./module";
import {
  type InterfacePackageConsumer,
  type InterfacePackagePlan,
  type ManagerContext,
} from "./module-manager-context";
import { Logger } from "./module-manager-logger";

function hasRunningConsumer(
  manager: ManagerContext,
  packageName: string,
): boolean {
  return manager
    .collectInterfacePackageConsumers(packageName)
    .some(
      ({ moduleId }) =>
        manager.loaded.get(moduleId)?.module.state !== ModuleState.Loaded,
    );
}

/**
 * Forgets the stubs whose shared copy is no longer the one their consumers
 * choose, with the instances evaluated from it.
 */
function dropOutdatedStubs(
  manager: ManagerContext,
  packageNames: string[],
): void {
  const outdated = packageNames.filter((packageName) => {
    const stub = manager.stubbedInterfacePackages.get(packageName);
    const chosen = chooseStubProvider(
      manager.collectInterfacePackageConsumers(packageName),
    );
    return (
      stub !== undefined &&
      stub.canonicalPackage.realRoot !== chosen?.resolvedPackage.realRoot
    );
  });
  if (outdated.length === 0) {
    return;
  }
  for (const packageName of outdated) {
    manager.stubbedInterfacePackages.delete(packageName);
    manager.resolver.interfacePackages.delete(packageName);
  }
  manager.buildBindings();
}

/**
 * Gives each stubbed interface package the copy its consumers share. A copy
 * a running module already uses stays the shared one.
 */
export function registerStubbedInterfaces(
  this: ManagerContext,
  stubbed: UnresolvedInterface[],
): void {
  const packageNames = [
    ...new Set(stubbed.map((entry) => entry.interfacePackage)),
  ].filter(
    (packageName) =>
      !this.stubbedInterfacePackages.has(packageName) ||
      !hasRunningConsumer(this, packageName),
  );
  dropOutdatedStubs(this, packageNames);
  for (const packageName of packageNames) {
    const entries = stubbed.filter(
      (entry) => entry.interfacePackage === packageName,
    );
    this.registerStubbedInterfacePackage(packageName, entries);
  }
  this.buildBindings();
}

interface ProvidingConsumer extends InterfacePackageConsumer {
  resolvedPackage: ResolvedPackage;
}

function hasCopy(
  consumer: InterfacePackageConsumer,
): consumer is ProvidingConsumer {
  return consumer.resolvedPackage !== undefined;
}

const UNVERSIONED = "0.0.0";

function copyVersion(consumer: ProvidingConsumer): string {
  return valid(consumer.resolvedPackage.version) ?? UNVERSIONED;
}

function satisfiesEveryRange(
  version: string,
  consumers: InterfacePackageConsumer[],
): boolean {
  return consumers.every((consumer) => {
    const range = validRange(consumer.range);
    return !range || satisfiesRange(version, range);
  });
}

/**
 * The consumer whose copy of a stubbed interface package becomes the shared
 * one: the highest version that every consumer's range accepts, or the
 * highest version when none does. Equal versions go to the first module id,
 * so the choice never depends on the order modules are declared in.
 */
function chooseStubProvider(
  consumers: InterfacePackageConsumer[],
): ProvidingConsumer | undefined {
  const candidates = consumers
    .filter(hasCopy)
    .sort(
      (left, right) =>
        compare(copyVersion(right), copyVersion(left)) ||
        compareModuleIds(left.moduleId, right.moduleId),
    );
  return (
    candidates.find((candidate) =>
      satisfiesEveryRange(copyVersion(candidate), consumers),
    ) ?? candidates[0]
  );
}

export function registerStubbedInterfacePackage(
  this: ManagerContext,
  packageName: string,
  entries: UnresolvedInterface[],
): void {
  const consumers = this.collectInterfacePackageConsumers(packageName);
  const provider = chooseStubProvider(consumers);
  if (!provider) {
    return;
  }
  const canonicalPackage = provider.resolvedPackage;
  this.stubbedInterfacePackages.set(packageName, {
    canonicalPackage,
    provider: provider.moduleId,
  });
  this.interfacePackagePlans.set(packageName, {
    canonicalPackage,
    provider: provider.moduleId,
    consumers,
  });
  this.registerInterfacePackage(packageName, canonicalPackage, true);
  logStubInterfaceWarningOnce(
    packageName,
    entries.some((entry) => entry.standalone),
  );
}

export function applyInterfaceStubs(this: ManagerContext): void {
  const implemented = this.collectImplementedInterfaces();
  const stubbed = Array.from(this.stubbedInterfacePackages);
  for (const [interfaceName, { canonicalPackage }] of stubbed) {
    if (implemented.has(interfaceName)) {
      this.stubbedInterfacePackages.delete(interfaceName);
      this.resolver.stubbedInterfacePackages.delete(interfaceName);
      continue;
    }
    if (!this.resolver.interfacePackages.has(interfaceName)) {
      this.registerInterfacePackage(interfaceName, canonicalPackage, true);
    }
    this.neutralizeInstances(interfaceName);
  }
}

export function neutralizeInstances(
  this: ManagerContext,
  interfaceName: string,
): void {
  for (const instance of this.resolver.instances.keysOf(interfaceName)) {
    let root: string | undefined;
    try {
      root = this.resolver.loadInstance(instance);
    } catch (err) {
      Logger.Error(`Failed to load interface '${instance}':`, err);
      continue;
    }
    if (root) {
      neutralizeInterfacePackage(root, interfaceName);
    }
  }
}

export function collectImplementedInterfaces(
  this: ManagerContext,
): Set<string> {
  const implemented = new Set<string>();
  for (const { module, config } of this.getAllManagedModules()) {
    for (const iface of module.manifest.implements ?? []) {
      if (!config.disabledExports?.has(iface)) {
        implemented.add(iface);
      }
    }
  }
  return implemented;
}

export function resolveInterfacePackagePaths(
  this: ManagerContext,
  interfaceSources: Map<string, Module[]>,
): void {
  for (const [ifacePkg, modules] of interfaceSources) {
    const module = [...modules].sort((left, right) =>
      compareModuleIds(left.id, right.id),
    )[0];
    if (!module) {
      continue;
    }
    const canonicalPackage = this.resolveImplementedPackage(ifacePkg, module);
    if (!canonicalPackage) {
      continue;
    }
    this.interfacePackagePlans.set(ifacePkg, {
      canonicalPackage,
      provider: module.id,
      consumers: this.collectInterfacePackageConsumers(ifacePkg),
    });
    this.registerInterfacePackage(ifacePkg, canonicalPackage, false);
  }
  for (const [packageName, stub] of this.stubbedInterfacePackages) {
    if (interfaceSources.has(packageName)) {
      continue;
    }
    this.interfacePackagePlans.set(packageName, {
      canonicalPackage: stub.canonicalPackage,
      provider: stub.provider,
      consumers: this.collectInterfacePackageConsumers(packageName),
    });
    this.registerInterfacePackage(packageName, stub.canonicalPackage, true);
  }
}

export function resolveImplementedPackage(
  this: ManagerContext,
  packageName: string,
  module: Module,
): ResolvedPackage | undefined {
  const resolvedPackage = resolvePackage(packageName, module.manifest.folder);
  if (resolvedPackage) {
    return resolvedPackage;
  }
  if (module.manifest.manifest.name !== packageName) {
    return undefined;
  }
  return {
    ...resolvePackageAtRoot(
      packageName,
      module.manifest.folder,
      module.manifest.version,
    ),
    antelopeJs: module.manifest.manifest.antelopeJs,
  };
}

function ownRange(
  dependencies: Record<string, string> | undefined,
  packageName: string,
): string | undefined {
  return dependencies && Object.hasOwn(dependencies, packageName)
    ? dependencies[packageName]
    : undefined;
}

export function collectInterfacePackageConsumers(
  this: ManagerContext,
  packageName: string,
): InterfacePackageConsumer[] {
  const consumers: InterfacePackageConsumer[] = [];
  for (const { module } of this.loaded.values()) {
    const manifest = module.manifest.manifest;
    const range =
      ownRange(manifest.dependencies, packageName) ??
      ownRange(manifest.optionalDependencies, packageName);
    if (!range) {
      continue;
    }
    consumers.push({
      moduleId: module.id,
      range,
      resolvedPackage: resolvePackage(packageName, module.manifest.folder),
    });
  }
  return consumers;
}

export function registerInterfacePackage(
  this: ManagerContext,
  packageName: string,
  resolvedPackage: ResolvedPackage,
  isStubbed = false,
): void {
  this.resolver.interfacePackages.set(packageName, resolvedPackage.root);
  this.resolver.interfacePackageEntries.set(packageName, resolvedPackage.entry);
  this.resolver.interfacePackageResolveFrom.set(
    packageName,
    resolvedPackage.resolveFrom,
  );
  if (isStubbed) {
    this.resolver.stubbedInterfacePackages.add(packageName);
  } else {
    this.resolver.stubbedInterfacePackages.delete(packageName);
  }
  const implementations = resolvedPackage.antelopeJs?.implements;
  if (Array.isArray(implementations) && implementations.includes(packageName)) {
    this.resolver.lifecycleInterfacePackages.add(packageName);
    return;
  }
  this.resolver.lifecycleInterfacePackages.delete(packageName);
}

export function findInterfaceRangeConflicts(
  this: ManagerContext,
): InterfaceRangeConflict[] {
  return [...this.interfacePackagePlans].flatMap(([name, plan]) =>
    this.findRangeConflicts(name, plan),
  );
}

export function findInterfaceBumps(this: ManagerContext): InterfaceBump[] {
  return listBumps(this.interfacePackagePlans, this.getAllManagedModules());
}

export function validateInterfacePackages(this: ManagerContext): void {
  const rangeConflicts = this.findInterfaceRangeConflicts();
  const preloadedCopies = this.findPreloadedCopies();
  if (rangeConflicts.length === 0 && preloadedCopies.length === 0) {
    return;
  }
  throw new InterfaceResolutionError({ rangeConflicts, preloadedCopies });
}

export function findRangeConflicts(
  this: ManagerContext,
  packageName: string,
  plan: InterfacePackagePlan,
): InterfaceRangeConflict[] {
  return plan.consumers.flatMap((consumer) => {
    const range = validRange(consumer.range);
    const { version } = plan.canonicalPackage;
    if (!range || (version !== undefined && satisfiesRange(version, range))) {
      return [];
    }
    return [
      {
        moduleId: consumer.moduleId,
        packageName,
        range: consumer.range,
        canonical: plan.canonicalPackage,
        provider: plan.provider,
        consumerCopy: consumer.resolvedPackage,
      },
    ];
  });
}

/**
 * Lists the consumers whose own copy of a planned interface package is
 * already loaded, each with the first file loaded from that copy.
 */
export function findPreloadedCopies(
  this: ManagerContext,
): PreloadedInterfaceCopy[] {
  const candidates = [...this.interfacePackagePlans].flatMap(
    ([packageName, { canonicalPackage: canonical, consumers }]) =>
      consumers.flatMap(({ moduleId, resolvedPackage: copy }) =>
        copy && copy.realRoot !== canonical.realRoot
          ? [{ moduleId, packageName, copy, canonical }]
          : [],
      ),
  );
  const findCandidates = createLoadedFileLookup(
    candidates.map((candidate) => [candidate.copy.root, candidate]),
  );
  const loadedFiles = new Map<(typeof candidates)[number], string>();
  for (const filePath of Object.keys(require.cache)) {
    for (const candidate of findCandidates(filePath)) {
      if (!loadedFiles.has(candidate)) {
        loadedFiles.set(candidate, filePath);
      }
    }
  }
  return candidates.flatMap((candidate) => {
    const loadedFile = loadedFiles.get(candidate);
    return loadedFile ? [{ ...candidate, loadedFile }] : [];
  });
}
