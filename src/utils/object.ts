import type { ConfigValue } from "../types";
import { isObject, isPlainObject } from "./type-guards";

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
          isObject(sourceValue) && isObject(targetValue)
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

/**
 * Writes `value` at the dotted `path` of `target`, through any object on the
 * way, a class instance included, and creates the missing ones. A `target`
 * that is not an object has no path to write and is left as it is.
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
    const isLast = index === keys.length - 1;
    if (!isLast) {
      const present = key !== "__proto__" || Object.hasOwn(current, key);
      const existing = current[key];
      if (present && isObject(existing)) {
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
