import Module from "node:module";

import type {} from "../../node-module-internals";

export type ModuleLoader = typeof Module._load;

interface RequirePrototype {
  require: (
    this: Parameters<ModuleLoader>[1],
    request: string,
  ) => ReturnType<ModuleLoader>;
}

export interface LoaderHook {
  loadOriginal: ModuleLoader;
  isIntact(): boolean;
  remove(): void;
}

function hookModuleLoad(load: ModuleLoader): LoaderHook {
  const original = Module._load;
  Module._load = load;
  return {
    loadOriginal: original,
    isIntact: () => Module._load === load,
    remove: () => {
      Module._load = original;
    },
  };
}

/**
 * Bun never calls a replaced `Module._load`, and routes every `require`
 * through `Module.prototype.require`. Node does too, but there tracing tools
 * replace that method while a project runs, which the hook would report as an
 * external replacement.
 */
function hookModuleRequire(load: ModuleLoader): LoaderHook {
  const prototype: RequirePrototype = Module.prototype;
  const original = prototype.require;
  const hook: RequirePrototype["require"] = function (request) {
    return load(request, this);
  };
  prototype.require = hook;
  return {
    loadOriginal: (request, parent) => original.call(parent, request),
    isIntact: () => prototype.require === hook,
    remove: () => {
      prototype.require = original;
    },
  };
}

export const installLoaderHook = process.versions.bun
  ? hookModuleRequire
  : hookModuleLoad;
