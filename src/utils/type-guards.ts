interface TypeofTags {
  string: string;
  number: number;
  boolean: boolean;
  symbol: symbol;
  function: Function;
  object: object | null;
}

function hasTypeofTag<Tag extends keyof TypeofTags>(tag: Tag) {
  return (value: unknown): value is TypeofTags[Tag] => typeof value === tag;
}

/** Whether a value is a primitive string; boxed `String` objects are not. */
export const isString = hasTypeofTag("string");

/** Whether a value is a number, `NaN` and the infinities included. */
export const isNumber = hasTypeofTag("number");

/** Whether a value is a primitive boolean. */
export const isBoolean = hasTypeofTag("boolean");

/** Whether a value is a symbol. */
export const isSymbol = hasTypeofTag("symbol");

/** Whether a value is callable, class constructors included. */
export const isFunction = hasTypeofTag("function");

/** Whether a value is an object of any kind, `null` and arrays included. */
export const isObjectOrNull = hasTypeofTag("object");

export function isObjectOrArray(
  item: unknown,
): item is Record<string, unknown> {
  return isObjectOrNull(item) && item !== null;
}

export function isObject(item: unknown): item is Record<string, unknown> {
  return isObjectOrArray(item) && !Array.isArray(item);
}

/**
 * Whether a value is a plain object, safe to rebuild key by key.
 *
 * A `RegExp`, a `Date`, a `Map`, a `Buffer` or any class instance carries
 * state no enumerable key exposes: rebuilding one from its entries returns an
 * empty husk. Configuration holds such values, so every traversal that clones
 * has to tell them apart from the object literals it may safely copy.
 */
export function isPlainObject(item: unknown): item is Record<string, unknown> {
  if (!isObject(item)) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(item);
  return prototype === Object.prototype || prototype === null;
}
