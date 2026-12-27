import type * as TypeScript from "typescript";
import type { ConfigValue } from "../../types";
import {
  isBoolean,
  isIdentifierKey,
  isNumber,
  isObjectOrNull,
  isPlainObject,
  isString,
} from "../../utils";
import type { ModuleDeclarationChanges } from "./module-entry";

type TS = typeof TypeScript;

interface EditContext {
  ts: TS;
  fileName: string;
  /** One level of indentation, as the file writes it. */
  unit: string;
}

interface TextEdit {
  start: number;
  end: number;
  text: string;
}

const MODULES_KEY = "modules";
const DEFINE_CONFIG = "defineConfig";
const PACKAGE_SOURCE = "package";
const NEWLINE = "\n";
const CRLF = "\r\n";
const LEADING_SPACE = /^[ \t]*/;
const DEFAULT_UNIT = "  ";

export class ConfigEditError extends Error {}

function parse(context: EditContext, source: string): TypeScript.SourceFile {
  const { ts } = context;
  return ts.createSourceFile(
    context.fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

function rootObject(
  context: EditContext,
  file: TypeScript.SourceFile,
): TypeScript.ObjectLiteralExpression {
  const { ts } = context;
  const assignment = file.statements.find(
    (statement): statement is TypeScript.ExportAssignment =>
      ts.isExportAssignment(statement) && !statement.isExportEquals,
  );
  let expression = assignment?.expression;
  if (
    expression &&
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === DEFINE_CONFIG
  ) {
    expression = expression.arguments[0];
  }
  if (!expression || !ts.isObjectLiteralExpression(expression)) {
    throw new ConfigEditError(
      "The configuration's default export is not an object literal it can edit",
    );
  }
  return expression;
}

function propertyName(
  context: EditContext,
  property: TypeScript.ObjectLiteralElementLike,
): string | undefined {
  const { ts } = context;
  if (!ts.isPropertyAssignment(property)) return undefined;
  const { name } = property;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return undefined;
}

function findProperty(
  context: EditContext,
  object: TypeScript.ObjectLiteralExpression,
  name: string,
): TypeScript.PropertyAssignment | undefined {
  return object.properties.find(
    (property): property is TypeScript.PropertyAssignment =>
      propertyName(context, property) === name,
  );
}

/** Whether a shorthand, a method or an accessor of `object` is called `name`. */
function isGivenByName(
  context: EditContext,
  object: TypeScript.ObjectLiteralExpression,
  name: string,
): boolean {
  const { ts } = context;
  return object.properties.some(
    (property) =>
      !ts.isPropertyAssignment(property) &&
      property.name !== undefined &&
      !ts.isComputedPropertyName(property.name) &&
      property.name.text === name,
  );
}

/** Whether `object` has a spread or a computed key, which can stand for any name. */
function hasUnreadableNames(
  context: EditContext,
  object: TypeScript.ObjectLiteralExpression,
): boolean {
  const { ts } = context;
  return object.properties.some(
    (property) =>
      ts.isSpreadAssignment(property) ||
      ts.isComputedPropertyName(property.name),
  );
}

/**
 * Refuses an edit that takes `name` as missing from `object` while the object
 * declares it, or may declare it, in a form {@link findProperty} cannot read:
 * a second declaration would replace the first one whole.
 */
function assertMissing(
  context: EditContext,
  object: TypeScript.ObjectLiteralExpression,
  name: string,
): void {
  if (
    isGivenByName(context, object, name) ||
    hasUnreadableNames(context, object)
  ) {
    throw new ConfigEditError(
      `The configuration declares '${name}', or may declare it, through a shorthand, a spread or a computed key it cannot edit`,
    );
  }
}

function lineIndent(source: string, position: number): string {
  const lineStart = source.lastIndexOf(NEWLINE, position - 1) + 1;
  return source.slice(lineStart).match(LEADING_SPACE)?.[0] ?? "";
}

/** `value` as source text, its continuation lines indented by `indent`. */
function serializeValue(
  value: ConfigValue,
  unit: string,
  indent: string,
): string {
  return serializeAt(value, unit, 0).split(NEWLINE).join(`${NEWLINE}${indent}`);
}

function serializeScalar(value: ConfigValue): string {
  if (value === undefined) return "undefined";
  const isWritable =
    value === null ||
    isString(value) ||
    isBoolean(value) ||
    (isNumber(value) && Number.isFinite(value));
  if (!isWritable) {
    throw new ConfigEditError(
      `It cannot write ${String(value)} to the configuration`,
    );
  }
  return JSON.stringify(value);
}

function serializeAt(value: ConfigValue, unit: string, depth: number): string {
  if (value === null || !isObjectOrNull(value)) {
    return serializeScalar(value);
  }
  const inner = unit.repeat(depth + 1);
  const outer = unit.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item: ConfigValue) =>
      serializeAt(item, unit, depth + 1),
    );
    return `[\n${items.map((item) => `${inner}${item}`).join(",\n")},\n${outer}]`;
  }
  if (!isPlainObject(value)) {
    throw new ConfigEditError(
      `It cannot write a ${value.constructor.name} to the configuration`,
    );
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "{}";
  const lines = entries.map(
    ([key, v]: [string, ConfigValue]) =>
      `${inner}${formatKey(key)}: ${serializeAt(v, unit, depth + 1)}`,
  );
  return `{\n${lines.join(",\n")},\n${outer}}`;
}

function formatKey(key: string): string {
  return isIdentifierKey(key) ? key : JSON.stringify(key);
}

/** The end of the comma that follows `property`, past any comment, if one does. */
function commaEnd(
  context: EditContext,
  source: string,
  property: TypeScript.ObjectLiteralElementLike,
): number | undefined {
  const { ts } = context;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true);
  scanner.setText(source, property.end);
  return scanner.scan() === ts.SyntaxKind.CommaToken
    ? scanner.getTokenEnd()
    : undefined;
}

/**
 * The end of what the line of `property` holds for it: the property, its
 * comma, and the comments that follow them on that line.
 */
function propertyLineEnd(
  context: EditContext,
  source: string,
  property: TypeScript.ObjectLiteralElementLike,
): number {
  const end = commaEnd(context, source, property) ?? property.end;
  const comments = context.ts.getTrailingCommentRanges(source, end);
  return comments?.at(-1)?.end ?? end;
}

function closingBrace(object: TypeScript.ObjectLiteralExpression): number {
  return object.end - 1;
}

/**
 * Adds `key: value` as the object's last property, after a comma, at the
 * indentation of its other properties.
 */
function insertProperty(
  context: EditContext,
  source: string,
  object: TypeScript.ObjectLiteralExpression,
  key: string,
  value: ConfigValue,
): TextEdit {
  const close = closingBrace(object);
  const closeIndent = lineIndent(source, close);
  const last = object.properties.at(-1);
  const indent = last
    ? lineIndent(source, last.getStart())
    : `${closeIndent}${context.unit}`;
  const property = `${indent}${formatKey(key)}: ${serializeValue(value, context.unit, indent)},`;
  if (!last) {
    const text = `{\n${property}\n${closeIndent}}`;
    return { start: object.getStart(), end: object.end, text };
  }
  const hasComma = commaEnd(context, source, last) !== undefined;
  const end = propertyLineEnd(context, source, last);
  const text = `${hasComma ? "" : ","}${source.slice(last.end, end)}\n${property}`;
  return { start: last.end, end, text };
}

function replaceValue(
  context: EditContext,
  source: string,
  property: TypeScript.PropertyAssignment,
  value: ConfigValue,
): TextEdit {
  const indent = lineIndent(source, property.getStart());
  return {
    start: property.initializer.getStart(),
    end: property.initializer.end,
    text: serializeValue(value, context.unit, indent),
  };
}

/** Removes a property with its line, its comma and the comments beside it. */
function removeProperty(
  context: EditContext,
  source: string,
  property: TypeScript.ObjectLiteralElementLike,
): TextEdit {
  const lineStart = source.lastIndexOf(NEWLINE, property.getStart() - 1) + 1;
  const before = source.slice(lineStart, property.getStart());
  const lineEnd = propertyLineEnd(context, source, property);
  const newline = source.slice(lineEnd).match(/^[ \t]*\r?\n/);
  if (before.trim() !== "" || !newline) {
    const end = commaEnd(context, source, property) ?? property.end;
    return { start: property.getStart(), end, text: "" };
  }
  return { start: lineStart, end: lineEnd + newline[0].length, text: "" };
}

/** Applies `edit`, written with `\n`, with the line ends of `source`. */
function applyEdit(source: string, edit: TextEdit): string {
  const text = source.includes(CRLF)
    ? edit.text.replaceAll(/\r?\n/g, CRLF)
    : edit.text;
  return `${source.slice(0, edit.start)}${text}${source.slice(edit.end)}`;
}

/** The file's indentation step: that of the configuration's first property. */
function detectUnit(context: EditContext, source: string): string {
  const root = rootObject(context, parse(context, source));
  const [first] = root.properties;
  if (!first) return DEFAULT_UNIT;
  const outer = lineIndent(source, root.getStart());
  const inner = lineIndent(source, first.getStart());
  return inner.slice(outer.length) || DEFAULT_UNIT;
}

function modulesObject(
  context: EditContext,
  file: TypeScript.SourceFile,
): TypeScript.ObjectLiteralExpression | undefined {
  const root = rootObject(context, file);
  const property = findProperty(context, root, MODULES_KEY);
  if (!property) {
    assertMissing(context, root, MODULES_KEY);
    return undefined;
  }
  if (!context.ts.isObjectLiteralExpression(property.initializer)) {
    throw new ConfigEditError(
      "The configuration's `modules` is not an object literal it can edit",
    );
  }
  return property.initializer;
}

function assertParses(context: EditContext, source: string): void {
  const file: TypeScript.SourceFile & {
    parseDiagnostics?: readonly TypeScript.Diagnostic[];
  } = parse(context, source);
  if ((file.parseDiagnostics ?? []).length > 0) {
    throw new ConfigEditError("The edited configuration would not parse");
  }
}

function createContext(ts: TS, fileName: string, source: string): EditContext {
  const context = { ts, fileName, unit: DEFAULT_UNIT };
  return { ...context, unit: detectUnit(context, source) };
}

interface EnsuredEntry {
  source: string;
  /** The entry was just written whole from the changes. */
  isNew: boolean;
}

/** Module `key`'s entry as an object literal, which it must be by now. */
function entryObject(
  context: EditContext,
  source: string,
  key: string,
): TypeScript.ObjectLiteralExpression {
  const modules = modulesObject(context, parse(context, source));
  const entry = modules && findProperty(context, modules, key);
  if (!entry || !context.ts.isObjectLiteralExpression(entry.initializer)) {
    throw new ConfigEditError(`Module '${key}' has no entry it can edit`);
  }
  return entry.initializer;
}

/** Rewrites one field of an existing entry, adds it, or removes it. */
function setEntryField(
  context: EditContext,
  source: string,
  key: string,
  field: string,
  value: ConfigValue,
): string {
  const object = entryObject(context, source, key);
  const property = findProperty(context, object, field);
  if (value === undefined || value === null) {
    if (property) {
      return applyEdit(source, removeProperty(context, source, property));
    }
    assertMissing(context, object, field);
    return source;
  }
  if (!property && isGivenByName(context, object, field)) {
    throw new ConfigEditError(
      `Module '${key}' gives '${field}' by name, which it cannot edit`,
    );
  }
  const edit = property
    ? replaceValue(context, source, property, value)
    : insertProperty(context, source, object, field, value);
  return applyEdit(source, edit);
}

/**
 * Turns a string shorthand entry (`"pkg": "^1.0.0"`) into the object it
 * stands for, so its fields can be edited one by one.
 */
function expandShorthand(
  context: EditContext,
  source: string,
  entry: TypeScript.PropertyAssignment,
  key: string,
): string {
  const { ts } = context;
  if (!ts.isStringLiteralLike(entry.initializer)) return source;
  const expanded = {
    source: {
      type: PACKAGE_SOURCE,
      package: key,
      version: entry.initializer.text,
    },
  };
  return applyEdit(source, replaceValue(context, source, entry, expanded));
}

function addEntry(
  context: EditContext,
  source: string,
  key: string,
  changes: ModuleDeclarationChanges,
): string {
  const file = parse(context, source);
  const modules = modulesObject(context, file);
  const fields = Object.fromEntries(
    Object.entries(changes).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  );
  const edit = modules
    ? insertProperty(context, source, modules, key, fields)
    : insertProperty(context, source, rootObject(context, file), MODULES_KEY, {
        [key]: fields,
      });
  return applyEdit(source, edit);
}

function ensureEntry(
  context: EditContext,
  source: string,
  key: string,
  changes: ModuleDeclarationChanges,
): EnsuredEntry {
  const modules = modulesObject(context, parse(context, source));
  const entry = modules && findProperty(context, modules, key);
  if (!entry) {
    if (modules) assertMissing(context, modules, key);
    return { source: addEntry(context, source, key, changes), isNew: true };
  }
  const { ts } = context;
  if (
    !ts.isObjectLiteralExpression(entry.initializer) &&
    !ts.isStringLiteralLike(entry.initializer)
  ) {
    throw new ConfigEditError(
      `Module '${key}' is not declared by an object it can edit`,
    );
  }
  return { source: expandShorthand(context, source, entry, key), isNew: false };
}

/**
 * The configuration source with module `key`'s entry carrying `changes`:
 * each given field is rewritten in place, added, or removed when set to
 * `undefined` or `null`, and nothing else in the file moves. The entry is added when
 * the file has none.
 *
 * @throws ConfigEditError when the file has nothing it can edit safely
 */
export function setModuleEntry(
  ts: TS,
  fileName: string,
  source: string,
  key: string,
  changes: ModuleDeclarationChanges,
): string {
  const context = createContext(ts, fileName, source);
  const ensured = ensureEntry(context, source, key, changes);
  const result = ensured.isNew
    ? ensured.source
    : Object.entries(changes).reduce(
        (current, [field, value]) =>
          setEntryField(context, current, key, field, value),
        ensured.source,
      );
  assertParses(context, result);
  return result;
}

/**
 * The configuration source without module `key`'s entry, the rest of the
 * file untouched. Returns the source as is when there is no such entry.
 */
export function removeModuleEntry(
  ts: TS,
  fileName: string,
  source: string,
  key: string,
): string {
  const context = createContext(ts, fileName, source);
  const modules = modulesObject(context, parse(context, source));
  const entry = modules && findProperty(context, modules, key);
  if (!entry) {
    if (modules) assertMissing(context, modules, key);
    return source;
  }
  const result = applyEdit(source, removeProperty(context, source, entry));
  assertParses(context, result);
  return result;
}
