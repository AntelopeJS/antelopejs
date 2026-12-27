import {
  AsyncProxy,
  IsInterfaceProxy,
  RegisteringProxy,
} from "@antelopejs/interface-core";
import { Logging } from "@antelopejs/interface-core/logging";
import Module from "node:module";
import path from "node:path";
import type {} from "../../node-module-internals";
import { isFunction, isObject, isObjectOrArray } from "../../utils";

const Logger = new Logging.Channel("loader");

/**
 * The proxy classes under the type their default type argument names.
 * `instanceof` against the generic class narrows to `AsyncProxy<any>` or
 * `RegisteringProxy<any>`, which the helpers below, typed with the defaults,
 * reject as unsafe.
 */
export const AsyncProxyClass: new (...args: never[]) => AsyncProxy = AsyncProxy;
const RegisteringProxyClass: new (...args: never[]) => RegisteringProxy =
  RegisteringProxy;
const warned = new Set<string>();

const NO_PROVIDER_REASON = "has no provider for this async method";

function makeRejection(interfaceName: string, reason: string): Promise<never> {
  const hint =
    reason === NO_PROVIDER_REASON
      ? " Add a module that implements it to the project, then restart the project to enable this call."
      : "";
  return Promise.reject(
    new Error(
      `Interface '${interfaceName}' ${reason}; the call was rejected.${hint}`,
    ),
  );
}

function neutralizeAsyncProxy(
  proxy: AsyncProxy,
  interfaceName: string,
  reason: string,
): void {
  proxy.onCall(() => makeRejection(interfaceName, reason), true);
}

function neutralizeRegisteringProxy(
  proxy: RegisteringProxy,
  interfaceName: string,
  reason: string,
): void {
  proxy.onRegister((id) => {
    Logger.Trace(
      `Interface '${interfaceName}' ${reason}; registration '${String(id)}' recorded but inert.`,
    );
  }, true);
  proxy.onUnregister(() => {});
}

/** Whether a provider answers `proxy`, as it does one that another interface declares. */
function isServed(proxy: {
  attachment?: unknown;
  handlers?: unknown;
}): boolean {
  return (
    proxy.attachment !== undefined ||
    (isObject(proxy.handlers) && proxy.handlers.register !== undefined)
  );
}

/** A module whose exports are walked: a Node module record, or its stand-in. */
type ExportingModule = Pick<NodeModule, "exports">;

interface Neutralization {
  interfaceName: string;
  reason: string;
  seen: WeakSet<object>;
  /** Leaves out the proxies a provider answers. */
  keepsServed?: boolean;
}

/**
 * Neutralizes every proxy that `module` exports, depth first in the order
 * its objects, functions and classes list their values, without descending
 * into a proxy or an event proxy.
 */
function walk(
  module: ExportingModule,
  { interfaceName, reason, seen, keepsServed = false }: Neutralization,
): void {
  const pending: unknown[] = [module.exports];
  while (pending.length > 0) {
    const listed = pending.pop();
    const value =
      isFunction(listed) &&
      "proxy" in listed &&
      listed.proxy instanceof AsyncProxyClass
        ? listed.proxy
        : listed;
    if (!(isObjectOrArray(value) || isFunction(value)) || seen.has(value)) {
      continue;
    }
    seen.add(value);
    const isKept = keepsServed && isObject(value) && isServed(value);

    if (value instanceof AsyncProxyClass) {
      if (!isKept) {
        neutralizeAsyncProxy(value, interfaceName, reason);
      }
      continue;
    }
    if (value instanceof RegisteringProxyClass) {
      if (!isKept) {
        neutralizeRegisteringProxy(value, interfaceName, reason);
      }
      continue;
    }
    if (IsInterfaceProxy(value, "event")) {
      continue;
    }

    const items: unknown[] = Object.values(value);
    for (let index = items.length - 1; index >= 0; index -= 1) {
      pending.push(items[index]);
    }
  }
}

/**
 * Makes the proxies that one file of an unprovided interface exports reject
 * instead of waiting, except those a provider answers.
 */
export function neutralizeInterfaceAsyncProxies(
  module: ExportingModule,
  interfaceName: string,
): void {
  walk(module, {
    interfaceName,
    reason: NO_PROVIDER_REASON,
    seen: new WeakSet(),
    keepsServed: true,
  });
}

function isWithin(filePath: string, dirPath: string): boolean {
  const normalizedDir = path.resolve(dirPath);
  const normalizedFile = path.resolve(filePath);
  if (normalizedFile === normalizedDir) {
    return true;
  }
  return normalizedFile.startsWith(normalizedDir + path.sep);
}

/**
 * Makes every async proxy of an interface package reject instead of waiting.
 *
 * `reason` describes why the interface can no longer be served, and reaches
 * the caller verbatim: a module that awaits a proxy of a provider that will
 * never construct needs to be told which module died, not to wait forever.
 */
export function neutralizeInterfacePackage(
  packageRoot: string,
  interfaceName: string,
  reason: string = NO_PROVIDER_REASON,
): void {
  const cache = Module._cache;
  const seen = new WeakSet<object>();
  for (const filename of Object.keys(cache)) {
    if (!isWithin(filename, packageRoot)) {
      continue;
    }
    walk(cache[filename], { interfaceName, reason, seen });
  }
}

export function logStubInterfaceWarningOnce(
  interfaceName: string,
  standalone = false,
): void {
  if (warned.has(interfaceName)) {
    return;
  }
  warned.add(interfaceName);
  if (standalone) {
    Logger.Trace(
      `Interface '${interfaceName}' has no implementing module; running standalone. ` +
        `Proxy methods that require a provider will reject.`,
    );
    return;
  }
  Logger.Warn(
    `Optional interface '${interfaceName}' has no provider; ` +
      `async calls on it will reject, sync usage will no-op.`,
  );
}

export function clearStubInterfaceWarnings(): void {
  warned.clear();
}
