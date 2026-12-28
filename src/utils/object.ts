import type { ConfigValue } from "../types";
import { isObject, isObjectOrArray, isPlainObject } from "./type-guards";

/**
 * A deep copy of `value`: arrays and plain objects are rebuilt, and every other
 * value, such as a RegExp, a function or a class instance, is kept by identity.
 */
export function cloneValue(value: ConfigValue): ConfigValue {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map((item) => cloneValue(item));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneValue(item)]),
    );
  }

  return value;
}

/**
 * A copy of `target` with each of `sources` merged over it in turn. Two plain
 * objects at the same key are merged. Any other value, such as an array, a
 * RegExp or a class instance, replaces the one at its key.
 */
export function mergeDeep<T extends object>(
  target: T,
  ...sources: Array<Partial<T> | undefined>
): T {
  const result: T = { ...target };

  for (const source of sources) {
    if (!source) continue;
    const entries: ObjectEntry[] = Object.entries(source);
    for (const [key, sourceValue] of entries) {
      const targetValue: unknown = Object.getOwnPropertyDescriptor(
        result,
        key,
      )?.value;

      Object.defineProperty(result, key, {
        value:
          isPlainObject(sourceValue) && isPlainObject(targetValue)
            ? mergeDeep(targetValue, sourceValue)
            : sourceValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return result;
}

type ObjectEntry = [string, unknown];

function assertListEntry(list: unknown[], keys: string[], depth: number): void {
  if (Array.from(list.keys(), String).includes(keys[depth])) {
    return;
  }
  throw new Error(
    `Configuration path '${keys.join(".")}' names no entry of the list '${keys.slice(0, depth).join(".")}': '${keys[depth]}' is not an index of that list, whose length is ${list.length}.`,
  );
}

/**
 * Writes `value` at the dotted `path` of `target`, through any object on the
 * way, a list or a class instance included, and creates the missing ones. A
 * segment that names no entry of a list throws. A `target` that is not an
 * object has no path to write and is left as it is.
 */
export function set(
  target: ConfigValue,
  path: string,
  value: string | number | boolean,
): void {
  if (!isObject(target)) {
    return;
  }
  const keys = path.split(".");
  let current = target;

  for (const [index, key] of keys.entries()) {
    if (Array.isArray(current)) {
      assertListEntry(current, keys, index);
    }
    const isLast = index === keys.length - 1;
    if (!isLast) {
      const present = key !== "__proto__" || Object.hasOwn(current, key);
      const existing = current[key];
      if (present && isObjectOrArray(existing)) {
        current = existing;
        continue;
      }
    }
    const created = {};
    const written = isLast ? value : created;
    if (key === "__proto__") {
      Object.defineProperty(current, key, {
        value: written,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      current[key] = written;
    }
    current = created;
  }
}
