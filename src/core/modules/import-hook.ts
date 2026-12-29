import { createRequire, type ModuleHooks, registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { currentImportUrl, isObject, reloadedESModuleUrl } from "../../utils";
import type { Resolver } from "./resolver";

const VIRTUAL_SCHEME = "ajs-virtual:";

type FindResolver = (
  request: string,
  importer: { filename: string },
) => Resolver | undefined;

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

/**
 * Makes an `import` and a `require` of the same request reach the same copy
 * of the same file. Node resolves imports without its CommonJS resolver, so
 * on its own it loads the importer's nested copy of an interface package,
 * which no provider implements. An interface instance is loaded through
 * `require` first, so that it evaluates in its own context. Bun has no such
 * hook.
 */
export function installImportHook(
  findResolver: FindResolver,
): ModuleHooks | undefined {
  if (process.versions.bun) {
    return undefined;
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
