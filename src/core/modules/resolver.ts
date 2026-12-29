import {
  getModuleContext,
  type ModuleExecutionContext,
  runWithModuleContext,
} from "@antelopejs/interface-core/internal";
import { ReleaseOwner } from "@antelopejs/interface-core/modules";
import path from "node:path";

import { normalizeExistingPath, resolvePackage } from "../../utils";
import {
  type BindingGraph,
  type CanonicalPackage,
  InterfaceInstances,
  neutralizeInterfaceAsyncProxies,
  ObservableMap,
  PathOwnerIndex,
  type PathOwnerRoot,
  readInterfacePackageInfo,
} from "../resolution";
import type { ModuleManifest } from "./module-manifest";
import type { PathMapper } from "./path-mapper";

export interface ModuleRef {
  id: string;
  manifest: ModuleManifest;
  /** The execution context of the module's running generation. */
  contextOwner?: string;
}

interface ResolverParent {
  filename?: string;
}

export interface ResolveResult {
  /** What Node's own resolver is asked for. */
  resolvedPath: string;
  /** Folder Node's resolver resolves `resolvedPath` from, instead of the importer's. */
  resolveFrom?: string;
  /** Interface instance the resolved file is moved into. */
  instance?: string;
}

interface FileOwner {
  module?: ModuleRef;
  instance?: string;
}

interface ConnectionRequest {
  index: number;
  request: string;
}

const CORE_PKG = "@antelopejs/interface-core";
const CORE_PACKAGE = resolvePackage(CORE_PKG, __dirname);
const CORE_RESOLVE_FROM = CORE_PACKAGE?.root ?? __dirname;
const CORE_ENTRY = CORE_PACKAGE?.entry ?? CORE_PKG;
const CONNECTION_PREFIX = "@ajs.connection/";
const INSTANCE_OWNER_SUFFIX = "#instance";
let nextResolver = 1;
const INTERFACE_CONTEXT_KIND = "interface";
const PACKAGE_NAME = /^(?:@[^/]+\/)?[^/]+/;
const RELATIVE_OR_ABSOLUTE = /^(\.{1,2}(\/|\\|$)|\/|[A-Za-z]:[\\/])/;

function parseConnection(request: string): ConnectionRequest | undefined {
  if (!request.startsWith(CONNECTION_PREFIX)) {
    return undefined;
  }
  const rest = request.slice(CONNECTION_PREFIX.length);
  const separator = rest.indexOf("/");
  const index = Number(rest.slice(0, separator));
  if (separator < 0 || !Number.isInteger(index)) {
    throw new Error(`Malformed connection path '${request}'.`);
  }
  return { index, request: rest.slice(separator + 1) };
}

function loadedModule(filePath: string): NodeJS.Module | undefined {
  return Object.hasOwn(require.cache, filePath)
    ? require.cache[filePath]
    : undefined;
}

/** The path a connection's interface instance is required from. */
export function connectionPath(index: number, packageName: string): string {
  return `${CONNECTION_PREFIX}${index}/${packageName}`;
}

/**
 * Resolves the requests modules and interface packages make.
 *
 * A request for an interface package resolves into the interface instance
 * the importer's bindings name: every importer bound the same way reaches the
 * same files, and each instance's proxies belong to a single provider.
 */
export class Resolver {
  public readonly moduleByFolder: Map<string, ModuleRef> = new ObservableMap(
    () => this.owners.invalidate(),
  );
  public readonly modulesById = new Map<string, ModuleRef>();
  public readonly interfacePackages: Map<string, string> = new ObservableMap(
    () => this.owners.invalidate(),
  );
  public readonly interfacePackageEntries = new Map<string, string>();
  public readonly interfacePackageResolveFrom = new Map<string, string>();
  public readonly lifecycleInterfacePackages = new Set<string>();
  public readonly stubbedInterfacePackages = new Set<string>();
  public stubModulePath?: string;
  public readonly instances = new InterfaceInstances(
    () => this.owners.invalidate(),
    (instance) => this.retireInstance(instance),
  );
  private bindings?: BindingGraph;
  /** Ends the owner of each instance, so that two projects never share one. */
  private readonly instanceOwnerSuffix = `${INSTANCE_OWNER_SUFFIX}${nextResolver++}`;
  private readonly instanceFiles = new Map<string, string>();
  /** The interface each loaded file of an undeclared, unprovided one belongs to. */
  private readonly unprovidedFiles = new Map<string, string>();
  private readonly owners = new PathOwnerIndex<FileOwner>(() =>
    this.listOwnerRoots(),
  );

  constructor(private pathMapper: PathMapper) {}

  /** Adopts the bindings computed for the loaded modules. */
  setBindings(graph: BindingGraph): void {
    this.bindings = graph;
    this.instances.update(
      graph,
      this.canonicalPackages(),
      this.fixedRoots(graph),
    );
  }

  resolve(request: string, parent?: ResolverParent): ResolveResult | undefined {
    const fileOwner = parent?.filename
      ? this.owners.findOwner(parent.filename)
      : undefined;
    if (fileOwner?.module) {
      const mapped = this.pathMapper.resolve(
        request,
        fileOwner.module.manifest,
      );
      if (mapped) {
        return { resolvedPath: mapped };
      }
    }
    return (
      this.resolveInterfaceCore(request) ??
      this.resolveInterfaceRequest(request, fileOwner ?? this.contextOwner())
    );
  }

  /** Moves a file Node resolved in a package's canonical copy into the instance `result` names. */
  locate(result: ResolveResult, resolvedPath: string): string {
    if (!result.instance) {
      return resolvedPath;
    }
    return this.instances.locate(result.instance, resolvedPath) ?? resolvedPath;
  }

  /**
   * Whether `parent` is a file of this project, or the code that runs is the
   * generation of a module this project holds.
   */
  ownsImporter(parent?: ResolverParent): boolean {
    if (parent?.filename && this.owners.findOwner(parent.filename)) {
      return true;
    }
    const context = getModuleContext();
    const module = context && this.modulesById.get(context.module);
    return (
      module?.contextOwner !== undefined &&
      module.contextOwner === context?.owner
    );
  }

  /** Whether this project holds the module or the interface instance `context` names. */
  ownsContext(context: ModuleExecutionContext): boolean {
    const module = this.modulesById.get(context.module);
    return (
      this.contextInstance(context) !== undefined ||
      (module !== undefined &&
        (context.owner === module.contextOwner ||
          context.owner === context.module))
    );
  }

  ownsResolutionContext(_request: string, parent?: ResolverParent): boolean {
    if (this.contextOwner()) {
      return true;
    }
    return Boolean(this.owners.findOwner(parent?.filename ?? ""));
  }

  /**
   * The interface instance whose files a request loads: the instance an
   * interface request resolves into, or, for a relative request made by an
   * instance's own file, that file's instance.
   */
  instanceToLoad(request: string, parent?: ResolverParent): string | undefined {
    const resolved = this.resolve(request, parent)?.instance;
    if (resolved) {
      return resolved;
    }
    if (!RELATIVE_OR_ABSOLUTE.test(request) || !parent?.filename) {
      return undefined;
    }
    return this.instanceOfFile(parent.filename);
  }

  /**
   * The interface whose files a request loads, when nothing in the project
   * provides or declares it and an interface nothing provides imports it. No
   * instance exists for it, as only the interfaces of modules have one.
   */
  unprovidedInterfaceToLoad(
    request: string,
    parent?: ResolverParent,
  ): string | undefined {
    if (!parent?.filename) {
      return undefined;
    }
    const importer = this.unprovidedFiles.get(parent.filename);
    if (RELATIVE_OR_ABSOLUTE.test(request)) {
      return importer;
    }
    const instance = this.instanceOfFile(parent.filename);
    if (!importer && !(instance && this.isStubbed(instance))) {
      return undefined;
    }
    const name = PACKAGE_NAME.exec(request)?.[0];
    if (!name || name === CORE_PKG || this.interfacePackages.has(name)) {
      return undefined;
    }
    const info = readInterfacePackageInfo(
      name,
      path.dirname(parent.filename),
      new Set(
        [...this.modulesById.values()].flatMap(
          ({ manifest }) => manifest.manifest.name ?? [],
        ),
      ),
    );
    return info ? name : undefined;
  }

  /**
   * Runs `load`, which loads the file `filePath` of `interfaceName`, an
   * interface {@link unprovidedInterfaceToLoad} named, and makes the calls no
   * provider answers reject.
   */
  loadUnprovidedFile<T>(
    interfaceName: string,
    filePath: string,
    load: () => T,
  ): T {
    this.unprovidedFiles.set(filePath, interfaceName);
    const loaded = load();
    const module = loadedModule(filePath);
    if (module) {
      neutralizeInterfaceAsyncProxies(module, interfaceName);
    }
    return loaded;
  }

  private instanceOfFile(filePath: string): string | undefined {
    return (
      this.instanceFiles.get(filePath) ??
      this.owners.findOwner(filePath)?.instance
    );
  }

  /** Whether nothing provides the interface of `instance`, so its calls reject. */
  private isStubbed(instance: string): boolean {
    const descriptor = this.instances.describe(instance);
    return (
      descriptor !== undefined &&
      !descriptor.provider &&
      this.stubbedInterfacePackages.has(descriptor.interfaceName)
    );
  }

  /** Records that `filePath` was loaded as part of the interface instance `instance`. */
  recordInstanceFile(instance: string, filePath: string): void {
    this.instanceFiles.set(filePath, instance);
  }

  /**
   * Evaluates an interface instance's files in the instance's own interface
   * context, so what they register, attach or schedule lives as long as the
   * instance, not as long as the module that happened to import it first.
   * An interface package that is its own provider module evaluates in that
   * module's context instead.
   */
  runInInstance<T>(instance: string, load: () => T): T {
    const descriptor = this.instances.describe(instance);
    if (
      !descriptor ||
      this.lifecycleInterfacePackages.has(descriptor.interfaceName)
    ) {
      return load();
    }
    return runWithModuleContext(
      {
        module: descriptor.interfaceName,
        owner: `${instance}${this.instanceOwnerSuffix}`,
        kind: INTERFACE_CONTEXT_KIND,
      },
      load,
    );
  }

  /**
   * Runs `load`, which loads the file `filePath` of the interface instance
   * `instance`. When nothing provides the interface, a file loaded for the
   * first time gets calls that reject, as the files loaded at startup did.
   */
  loadInstanceFile<T>(instance: string, filePath: string, load: () => T): T {
    const isFirstLoad = !loadedModule(filePath);
    const loaded = load();
    const module = loadedModule(filePath);
    const descriptor = this.instances.describe(instance);
    if (isFirstLoad && module && descriptor && this.isStubbed(instance)) {
      neutralizeInterfaceAsyncProxies(module, descriptor.interfaceName);
    }
    return loaded;
  }

  /**
   * Evaluates the entry of an interface instance, if it is not loaded yet,
   * and returns the root its files live in.
   */
  loadInstance(instance: string): string | undefined {
    const root = this.instances.rootOf(instance);
    const entry = this.instanceEntry(instance);
    if (!root || !entry) {
      return undefined;
    }
    this.runInInstance(instance, () => {
      require(entry);
    });
    return root;
  }

  /**
   * The entry an interface request must evaluate before the file it asked
   * for: a subpath of an interface package is loaded through the package's
   * declaration root, so a cycle between the two starts from the root.
   */
  entryToPrime(
    request: string,
    parent: ResolverParent | undefined,
    resolvedPath: string,
  ): string | undefined {
    const instance = this.resolve(request, parent)?.instance;
    const descriptor = instance && this.instances.describe(instance);
    if (
      !instance ||
      !descriptor ||
      this.lifecycleInterfacePackages.has(descriptor.interfaceName)
    ) {
      return undefined;
    }
    const entry = this.instanceEntry(instance);
    return entry && entry !== resolvedPath && !require.cache[entry]
      ? entry
      : undefined;
  }

  private instanceEntry(instance: string): string | undefined {
    const name = this.instances.describe(instance)?.interfaceName;
    const canonicalEntry = name
      ? (this.interfacePackageEntries.get(name) ??
        this.interfacePackages.get(name))
      : undefined;
    if (!canonicalEntry) {
      return undefined;
    }
    return (
      this.instances.locate(instance, normalizeExistingPath(canonicalEntry)) ??
      canonicalEntry
    );
  }

  /**
   * Root of the interface instance a file was loaded as part of, if any.
   * Callers need the root, not just a yes/no: whether a cached file may
   * survive a module reload depends on where the instance sits relative to
   * the module being reloaded.
   */
  getInterfaceGraphRoot(filePath: string): string | undefined {
    const instance = this.instanceOfFile(filePath);
    return instance ? this.instances.rootOf(instance) : undefined;
  }

  /** Deletes every interface instance copy. */
  releaseInstances(): void {
    this.instances.release();
  }

  clearCache(): void {
    this.instanceFiles.clear();
    this.unprovidedFiles.clear();
    this.owners.invalidate();
  }

  /**
   * Releases what a disposed instance's own body registered and attached, and
   * forgets the files recorded for it.
   */
  private retireInstance(instance: string): void {
    for (const [file, owner] of this.instanceFiles) {
      if (owner === instance) {
        this.instanceFiles.delete(file);
      }
    }
    ReleaseOwner(`${instance}${this.instanceOwnerSuffix}`);
  }

  private canonicalPackages(): Map<string, CanonicalPackage> {
    const canonical = new Map<string, CanonicalPackage>();
    for (const [name, root] of this.interfacePackages) {
      if (name !== CORE_PKG) {
        canonical.set(name, {
          root: path.resolve(root),
          realRoot: normalizeExistingPath(root),
        });
      }
    }
    return canonical;
  }

  private fixedRoots(graph: BindingGraph): Map<string, string> {
    const roots = new Map<string, string>();
    for (const [key, { interfaceName, provider }] of graph.instances) {
      const module = provider ? this.modulesById.get(provider) : undefined;
      if (
        this.lifecycleInterfacePackages.has(interfaceName) &&
        module?.manifest.manifest.name === interfaceName
      ) {
        roots.set(key, normalizeExistingPath(module.manifest.folder));
      }
    }
    return roots;
  }

  private resolveInterfaceCore(request: string): ResolveResult | undefined {
    if (request === CORE_PKG) {
      return { resolvedPath: CORE_ENTRY };
    }
    if (request.startsWith(`${CORE_PKG}/`)) {
      return { resolvedPath: request, resolveFrom: CORE_RESOLVE_FROM };
    }
    return undefined;
  }

  private resolveInterfaceRequest(
    request: string,
    owner: FileOwner | undefined,
  ): ResolveResult | undefined {
    const connection = parseConnection(request);
    const target = connection?.request ?? request;
    const found = this.findInterfacePackage(target);
    if (!found) {
      if (connection) {
        throw new Error(
          `Connection path '${request}' does not name an interface package.`,
        );
      }
      return undefined;
    }
    const [packageName, root] = found;
    const instance = connection
      ? this.connectionInstance(owner, packageName, connection.index)
      : this.instanceFor(owner, packageName);
    return {
      ...this.canonicalRequest(packageName, root, target),
      instance,
    };
  }

  private canonicalRequest(
    packageName: string,
    root: string,
    request: string,
  ): ResolveResult {
    if (request === packageName) {
      return {
        resolvedPath: this.interfacePackageEntries.get(packageName) ?? root,
      };
    }
    return {
      resolvedPath: request,
      resolveFrom: this.interfacePackageResolveFrom.get(packageName) ?? root,
    };
  }

  private findInterfacePackage(
    request: string,
  ): [packageName: string, root: string] | undefined {
    return [...this.interfacePackages].find(
      ([packageName]) =>
        packageName !== CORE_PKG &&
        (request === packageName || request.startsWith(`${packageName}/`)),
    );
  }

  private contextOwner(): FileOwner | undefined {
    const context = getModuleContext();
    if (!context) {
      return undefined;
    }
    const instance = this.contextInstance(context);
    if (instance) {
      return { instance };
    }
    const module = this.modulesById.get(context.module);
    return module ? { module } : undefined;
  }

  private contextInstance(context: ModuleExecutionContext): string | undefined {
    if (
      context.kind !== INTERFACE_CONTEXT_KIND ||
      !context.owner?.endsWith(this.instanceOwnerSuffix)
    ) {
      return undefined;
    }
    const instance = context.owner.slice(0, -this.instanceOwnerSuffix.length);
    return this.instances.describe(instance) ? instance : undefined;
  }

  private scopeOf(owner: FileOwner | undefined): ReadonlyMap<string, string> {
    if (owner?.module) {
      return this.bindings?.modules.get(owner.module.id)?.keys ?? new Map();
    }
    return owner?.instance ? this.instanceScope(owner.instance) : new Map();
  }

  private instanceScope(instance: string): ReadonlyMap<string, string> {
    const descriptor = this.instances.describe(instance);
    if (descriptor?.provider) {
      return this.bindings?.modules.get(descriptor.provider)?.keys ?? new Map();
    }
    const scope = new Map<string, string>();
    for (const key of descriptor?.dependencies ?? []) {
      const dependency = this.bindings?.instances.get(key);
      if (dependency) {
        scope.set(dependency.interfaceName, key);
      }
    }
    return scope;
  }

  private describeOwner(owner: FileOwner | undefined): string {
    if (owner?.module) {
      return `Module '${owner.module.id}'`;
    }
    return owner?.instance
      ? `Interface instance '${owner.instance}'`
      : "Code outside any module";
  }

  private instanceFor(
    owner: FileOwner | undefined,
    packageName: string,
  ): string | undefined {
    const bound = this.scopeOf(owner).get(packageName);
    if (bound) {
      return bound;
    }
    const keys = this.instances
      .keysOf(packageName)
      .filter((key) => !this.instances.describe(key)?.private);
    if (keys.length <= 1) {
      return keys[0];
    }
    throw new Error(
      `${this.describeOwner(owner)} imports ${packageName}, which has several instances (${keys.join(", ")}), but does not declare it; add it to the dependencies of the importing package.`,
    );
  }

  private connectionInstance(
    owner: FileOwner | undefined,
    packageName: string,
    index: number,
  ): string {
    const module = owner?.module;
    const key = module
      ? this.bindings?.modules
          .get(module.id)
          ?.connectionKeys.get(packageName)?.[index]
      : undefined;
    if (!key) {
      throw new Error(
        `${this.describeOwner(owner)} has no connection ${index} to ${packageName}.`,
      );
    }
    return key;
  }

  private listOwnerRoots(): PathOwnerRoot<FileOwner>[] {
    const modules = [...this.moduleByFolder].map(([root, module]) => ({
      root,
      owner: { module },
    }));
    const instances = [...this.instances.roots()].map(([instance, root]) => ({
      root,
      owner: { instance },
    }));
    return [...modules, ...instances];
  }
}
