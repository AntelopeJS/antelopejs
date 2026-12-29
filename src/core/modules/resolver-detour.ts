import type { ModuleExecutionContext } from "@antelopejs/interface-core/modules";
import Module from "node:module";
import path from "node:path";

import type {} from "../../node-module-internals";
import { type ImportHook, installImportHook } from "./import-hook";
import {
  installLoaderHook,
  type LoaderHook,
  type ModuleLoader,
} from "./loader-hook";
import type { ResolveResult, Resolver } from "./resolver";

type ModuleResolver = typeof Module._resolveFilename;
type ResolveParent = Parameters<ModuleResolver>[1];
type ResolveOptions = Parameters<ModuleResolver>[3];

interface ResolverLease {
  owner: symbol;
  resolver: Resolver;
}

class ResolverDetourCoordinator {
  private readonly leases: ResolverLease[] = [];
  private originalResolver?: ModuleResolver;
  private installedResolver?: ModuleResolver;
  private loaderHook?: LoaderHook;
  private importHook?: ImportHook;

  attach(owner: symbol, resolver: Resolver): boolean {
    if (this.leases.some((lease) => lease.owner === owner)) {
      return false;
    }
    this.ensureInstalled();
    this.leases.push({ owner, resolver });
    return true;
  }

  detach(owner: symbol): void {
    const leaseIndex = this.leases.findIndex((lease) => lease.owner === owner);
    if (leaseIndex === -1) {
      return;
    }
    this.leases[leaseIndex].resolver.clearCache();
    this.leases.splice(leaseIndex, 1);
    const ownsResolver = Module._resolveFilename === this.installedResolver;
    const ownsLoader = this.loaderHook?.isIntact() ?? false;
    if (this.leases.length > 0 && (!ownsResolver || !ownsLoader)) {
      this.throwHookReplacement(ownsResolver, ownsLoader);
    }
    if (this.leases.length > 0) {
      return;
    }
    if (ownsResolver && this.originalResolver) {
      Module._resolveFilename = this.originalResolver;
    }
    if (ownsLoader) {
      this.loaderHook?.remove();
    }
    this.releaseHooks();
    this.throwHookReplacement(ownsResolver, ownsLoader);
  }

  /**
   * Whether `context` belongs to another project than that of `resolver`. An
   * interface context does even once its project stopped: what an interface
   * body registered outlives it.
   */
  isForeign(resolver: Resolver, context: ModuleExecutionContext): boolean {
    return (
      !resolver.ownsContext(context) &&
      (context.kind === "interface" ||
        this.leases.some((lease) => lease.resolver.ownsContext(context)))
    );
  }

  /**
   * Installs the process hooks. Code that wraps a hook while a project runs
   * keeps calling it after the project released it, so a hook that is no
   * longer the installed one passes each call on to what it replaced.
   */
  private ensureInstalled(): void {
    if (this.installedResolver) {
      this.throwHookReplacement(
        Module._resolveFilename === this.installedResolver,
        this.loaderHook?.isIntact() ?? false,
      );
      return;
    }
    const original = Module._resolveFilename;
    const installed: ModuleResolver = (request, parent, isMain, options) =>
      this.installedResolver === installed
        ? this.resolve(request, parent, isMain, options)
        : original(request, parent, isMain, options);
    this.originalResolver = original;
    this.installedResolver = installed;
    Module._resolveFilename = installed;
    const loaderHook = installLoaderHook((request, parent, isMain) =>
      this.loaderHook === loaderHook
        ? this.load(request, parent, isMain)
        : loaderHook.loadOriginal(request, parent, isMain),
    );
    this.loaderHook = loaderHook;
    this.importHook = installImportHook((request, importer) =>
      this.findResolver(request, importer),
    );
  }

  private load(
    request: string,
    parent: ResolveParent,
    isMain?: boolean,
  ): ReturnType<ModuleLoader> {
    const activeResolver = this.findResolver(request, parent);
    const instance = activeResolver?.instanceToLoad(
      request,
      parent ?? undefined,
    );
    if (!activeResolver || !instance) {
      const loadOriginal = () =>
        this.loaderHook?.loadOriginal(request, parent, isMain);
      const unprovided = activeResolver?.unprovidedInterfaceToLoad(
        request,
        parent ?? undefined,
      );
      return activeResolver && unprovided
        ? activeResolver.loadUnprovidedFile(
            unprovided,
            this.resolveWith(activeResolver, request, parent, isMain),
            loadOriginal,
          )
        : loadOriginal();
    }
    const resolvedPath = this.resolveWith(
      activeResolver,
      request,
      parent,
      isMain,
      undefined,
    );
    const entry = activeResolver.entryToPrime(
      request,
      parent ?? undefined,
      resolvedPath,
    );
    activeResolver.recordInstanceFile(instance, resolvedPath);
    if (entry) {
      activeResolver.recordInstanceFile(instance, entry);
    }
    return activeResolver.runInInstance(instance, () => {
      if (entry) {
        this.loaderHook?.loadOriginal(entry, parent, isMain);
      }
      return activeResolver.loadInstanceFile(instance, resolvedPath, () =>
        this.loaderHook?.loadOriginal(resolvedPath, parent, isMain),
      );
    });
  }

  private resolve(
    request: string,
    parent: ResolveParent,
    isMain?: boolean,
    options?: ResolveOptions,
  ): string {
    const activeResolver = this.findResolver(request, parent);
    return this.resolveWith(activeResolver, request, parent, isMain, options);
  }

  private resolveWith(
    activeResolver: Resolver | undefined,
    request: string,
    parent: ResolveParent,
    isMain?: boolean,
    options?: ResolveOptions,
  ): string {
    const result = activeResolver?.resolve(request, parent ?? undefined);
    if (!activeResolver || !result) {
      return this.resolveOriginal(request, parent, isMain, options);
    }
    return this.resolveResult(activeResolver, result, parent, isMain, options);
  }

  private resolveResult(
    activeResolver: Resolver,
    result: ResolveResult,
    parent: ResolveParent,
    isMain?: boolean,
    options?: ResolveOptions,
  ): string {
    const contextParent = this.createResolutionParent(
      parent,
      result.resolveFrom,
    );
    const resolvedPath = this.resolveOriginal(
      result.resolvedPath,
      contextParent,
      isMain,
      options,
    );
    return activeResolver.locate(result, resolvedPath);
  }

  private resolveOriginal(...args: Parameters<ModuleResolver>): string {
    // SAFETY: only the installed hooks reach this, inside a lease, after ensureInstalled captured Node's resolver and before releaseHooks clears it.
    return this.originalResolver?.(...args) as string;
  }

  private createResolutionParent(
    parent: ResolveParent,
    resolveFrom?: string,
  ): (NonNullable<ResolveParent> & { paths?: string[] }) | ResolveParent {
    if (!resolveFrom) {
      return parent;
    }
    return {
      ...parent,
      filename: path.join(resolveFrom, "_"),
      paths: Module._nodeModulePaths(resolveFrom),
    };
  }

  /**
   * The resolver of the project a request comes from. With several projects,
   * the one that owns the importing file or the running module generation
   * wins, since two projects can hold modules of the same id.
   */
  private findResolver(
    request: string,
    parent: ResolveParent,
  ): Resolver | undefined {
    if (this.leases.length <= 1) {
      return this.leases.at(0)?.resolver;
    }
    const importer = parent ?? undefined;
    const newestFirst = this.leases.map(({ resolver }) => resolver).reverse();
    return (
      newestFirst.find((resolver) => resolver.ownsImporter(importer)) ??
      newestFirst.find((resolver) =>
        resolver.ownsResolutionContext(request, importer),
      ) ??
      newestFirst[0]
    );
  }

  private releaseHooks(): void {
    this.importHook?.deregister();
    this.importHook = undefined;
    this.originalResolver = undefined;
    this.installedResolver = undefined;
    this.loaderHook = undefined;
  }

  private throwHookReplacement(
    ownsResolver: boolean,
    ownsLoader: boolean,
  ): void {
    if (!ownsResolver) {
      throw new Error("Node module resolver hook was replaced externally");
    }
    if (!ownsLoader) {
      throw new Error("Node module loader hook was replaced externally");
    }
  }
}

const coordinator = new ResolverDetourCoordinator();

export class ResolverDetour {
  private readonly owner = Symbol("resolver-detour");

  constructor(private resolver: Resolver) {}

  attach(): boolean {
    return coordinator.attach(this.owner, this.resolver);
  }

  detach(): void {
    coordinator.detach(this.owner);
  }

  /**
   * Whether an event of this project reaches a handler registered in
   * `context`: any handler but those of another project of the process.
   */
  reaches(context: ModuleExecutionContext | undefined): boolean {
    return !context || !coordinator.isForeign(this.resolver, context);
  }
}
