import { createRequire, type ModuleHooks, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {} from "../../bun-globals";
import {
  currentImportUrl,
  isObject,
  normalizeExistingPath,
  reloadedESModuleUrl,
} from "../../utils";
import type { Resolver } from "./resolver";

const VIRTUAL_SCHEME = "ajs-virtual:";
const PACKAGE_REQUEST = /^[^./]/;
const BUN_IMPORT_KINDS = new Set(["import-statement", "dynamic-import"]);

type FindResolver = (
  request: string,
  importer: { filename: string },
) => Resolver | undefined;

export type ImportHook = Pick<ModuleHooks, "deregister">;

/** Requires an ES module whose code is `source`, and returns its cache entry, taken out of the cache. */
function requireSource(source: string): NodeModule | undefined {
  const id = `${VIRTUAL_SCHEME}${source}`;
  const hooks = registerHooks({
    resolve: (specifier, context, nextResolve) =>
      specifier === id
        ? { url: id, format: "module", shortCircuit: true }
        : nextResolve(specifier, context),
    load: (url, context, nextLoad) =>
      url === id
        ? { format: "module", source, shortCircuit: true }
        : nextLoad(url, context),
  });
  try {
    require(id);
    return require.cache[id];
  } finally {
    hooks.deregister();
    delete require.cache[id];
  }
}

/**
 * Puts the current copy of an evicted ES module in `require.cache`. Node
 * names an ES module that is required by its path alone, so a `require` would
 * otherwise return the copy that was evicted.
 */
function cacheCurrentCopy(filePath: string): void {
  const url = reloadedESModuleUrl(filePath);
  if (!url || Object.hasOwn(require.cache, filePath)) {
    return;
  }
  const from = `from ${JSON.stringify(url)};`;
  const namespace: unknown = requireSource(`export * as current ${from}`)
    ?.exports.current;
  const hasDefault = isObject(namespace) && "default" in namespace;
  const loaded = requireSource(
    `export * ${from}${hasDefault ? ` export { default } ${from}` : ""}`,
  );
  if (loaded) {
    loaded.id = filePath;
    loaded.filename = filePath;
    require.cache[filePath] = loaded;
  }
}

let findBunResolver: FindResolver | undefined;
let isBunPluginInstalled = false;

/**
 * Throws when a module's file `importer` imports an interface package and Bun
 * would load another copy than the one the module is bound to. The calls made
 * through that copy would reach no provider, or that of another module.
 */
function refuseUnboundCopy(
  bun: NonNullable<typeof globalThis.Bun>,
  specifier: string,
  importer: string,
): void {
  const parent = { filename: importer };
  const resolver = findBunResolver?.(specifier, parent);
  if (
    !resolver?.ownsImporter(parent) ||
    !resolver.resolve(specifier, parent)?.instance
  ) {
    return;
  }
  const bound = createRequire(importer).resolve(specifier);
  const imported = bun.resolveSync(specifier, path.dirname(importer));
  if (normalizeExistingPath(imported) === normalizeExistingPath(bound)) {
    return;
  }
  throw new Error(
    `${importer} cannot import '${specifier}' on Bun: Bun loads ${imported} instead of ${bound}, the copy bound to the module's provider. Load it with createRequire(import.meta.url)("${specifier}") from "node:module", compile the module to CommonJS, or run the project on Node.`,
  );
}

/**
 * Applies {@link refuseUnboundCopy} to each import until deregistered. The
 * plugin stays installed, since Bun can only remove every plugin at once.
 */
function checkBunImports(
  bun: NonNullable<typeof globalThis.Bun>,
  findResolver: FindResolver,
): ImportHook {
  findBunResolver = findResolver;
  if (!isBunPluginInstalled) {
    isBunPluginInstalled = true;
    bun.plugin({
      name: "antelopejs-interface-imports",
      setup: (build) => {
        build.onResolve(
          { filter: PACKAGE_REQUEST },
          ({ path: specifier, importer, kind }) => {
            if (kind && BUN_IMPORT_KINDS.has(kind)) {
              refuseUnboundCopy(bun, specifier, importer);
            }
            return undefined;
          },
        );
      },
    });
  }
  return {
    deregister: () => {
      findBunResolver = undefined;
    },
  };
}

/**
 * Makes an `import` and a `require` of the same request reach the same copy
 * of the same file. Node resolves imports without its CommonJS resolver, so
 * on its own it loads the importer's nested copy of an interface package,
 * which no provider implements. An interface instance is loaded through
 * `require` first, so that it evaluates in its own context. Bun has no such
 * hook, so there an import that would reach another copy fails.
 */
export function installImportHook(findResolver: FindResolver): ImportHook {
  if (globalThis.Bun) {
    return checkBunImports(globalThis.Bun, findResolver);
  }
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.conditions.includes("import")) {
        const resolved = nextResolve(specifier, context);
        if (resolved.url.startsWith("file:")) {
          cacheCurrentCopy(fileURLToPath(resolved.url));
        }
        return resolved;
      }
      const importer = context.parentURL?.startsWith("file:")
        ? { filename: fileURLToPath(context.parentURL) }
        : undefined;
      const result =
        importer &&
        findResolver(specifier, importer)?.resolve(specifier, importer);
      if (!importer || !result) {
        const resolved = nextResolve(specifier, context);
        return { ...resolved, url: currentImportUrl(resolved.url) };
      }
      const requireAsImporter = createRequire(importer.filename);
      if (result.instance) {
        requireAsImporter(specifier);
      }
      const filePath = requireAsImporter.resolve(specifier);
      return {
        url: currentImportUrl(pathToFileURL(filePath).href),
        shortCircuit: true,
      };
    },
  });
}
