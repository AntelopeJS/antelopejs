import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { isDeepStrictEqual } from "node:util";
import type * as TypeScript from "typescript";

import { CliError } from "../core/output";
import { printNode, toNode } from "./config-layout";
import {
  insertionEdit,
  removalEdit,
  replacementEdit,
  type SourceEdit,
  type SourceLayout,
  type ValueSource,
} from "./config-source-edits";
import { isFunction, isIdentifierKey, isPlainObject, isString } from "../utils";

const FUNCTION_BASED_TS_CONFIG_ERROR =
  "Cannot update antelope.config.ts automatically when default export is function-based.";
const UNSUPPORTED_EXPORT_REASON =
  "The command edits an object written after export default, inside defineConfig() or not, or in a constant the file only declares and exports.";
const NOT_A_LITERAL_REASON =
  "The value there is not a plain literal, so the command cannot change it without replacing source code with evaluated values.";
const SET_AGAIN_REASON =
  "The same object holds the key twice, or a spread or computed key that may set it, so the change could be without effect.";
const HOLDS_COMMENTS_REASON =
  "The value there holds comments, which the command would delete by writing the value again.";

type ConfigPath = readonly string[];

/** One difference between the configuration a file evaluates to and the one a command wants written. */
type ConfigChange =
  | { kind: "set"; path: ConfigPath; value: unknown }
  | { kind: "add"; path: ConfigPath; value: unknown }
  | { kind: "remove"; path: ConfigPath };

interface SourceContext extends SourceLayout {
  fileName: string;
}

function formatPath(path: ConfigPath): string {
  return path
    .map((key, index) => {
      if (!isIdentifierKey(key)) return `[${JSON.stringify(key)}]`;
      return index === 0 ? key : `.${key}`;
    })
    .join("");
}

function diffConfig<Fields extends Record<string, unknown>>(
  before: Fields,
  after: Fields,
  path: ConfigPath = [],
): ConfigChange[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].flatMap((key): ConfigChange[] => {
    const previous = Object.hasOwn(before, key) ? before[key] : undefined;
    const next = Object.hasOwn(after, key) ? after[key] : undefined;
    const keyPath = [...path, key];
    if (next === undefined) {
      return previous === undefined ? [] : [{ kind: "remove", path: keyPath }];
    }
    if (previous === undefined) {
      return [{ kind: "add", path: keyPath, value: next }];
    }
    if (isPlainObject(previous) && isPlainObject(next)) {
      return diffConfig(previous, next, keyPath);
    }
    const sameFunction =
      isFunction(previous) &&
      isFunction(next) &&
      previous.toString() === next.toString();
    if (sameFunction || isDeepStrictEqual(previous, next)) {
      return [];
    }
    return [{ kind: "set", path: keyPath, value: next }];
  });
}

function unwrapExpression(
  ts: typeof TypeScript,
  expression: TypeScript.Expression,
): TypeScript.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** Whether `callee` is `defineConfig`, under the name the file imports it by. */
function isDefineConfig(
  ts: typeof TypeScript,
  callee: TypeScript.Expression,
): boolean {
  if (!ts.isIdentifier(callee)) {
    return false;
  }
  const imported = callee
    .getSourceFile()
    .statements.filter((statement) => ts.isImportDeclaration(statement))
    .map((statement) => statement.importClause?.namedBindings)
    .flatMap((bindings) =>
      bindings && ts.isNamedImports(bindings) ? [...bindings.elements] : [],
    )
    .find((specifier) => specifier.name.text === callee.text);
  return (imported?.propertyName ?? callee).text === "defineConfig";
}

/** The number of times `node` uses the variable `name`, its declaration included. */
function countUses(
  ts: typeof TypeScript,
  node: TypeScript.Node,
  name: string,
): number {
  if (ts.isIdentifier(node)) {
    const { parent } = node;
    const isKey =
      (ts.isPropertyAssignment(parent) ||
        ts.isPropertyAccessExpression(parent)) &&
      parent.name === node;
    return node.text === name && !isKey ? 1 : 0;
  }
  let uses = 0;
  ts.forEachChild(node, (child) => {
    uses += countUses(ts, child, name);
  });
  return uses;
}

/**
 * The value of the top-level constant `reference` names, when the file uses
 * the constant there and nowhere else: another use may change the object after
 * its declaration, so an edit of the literal could be without effect.
 */
function constantValue(
  ts: typeof TypeScript,
  reference: TypeScript.Identifier,
): TypeScript.Expression | undefined {
  const sourceFile = reference.getSourceFile();
  const declaration = sourceFile.statements
    .filter((statement) => ts.isVariableStatement(statement))
    .map((statement) => statement.declarationList)
    .filter((list) => (list.flags & ts.NodeFlags.Const) !== 0)
    .flatMap((list) => [...list.declarations])
    .find(({ name }) => ts.isIdentifier(name) && name.text === reference.text);
  const isOnlyUse = countUses(ts, sourceFile, reference.text) === 2;
  return isOnlyUse ? declaration?.initializer : undefined;
}

/** The configuration `expression` stands for, through `defineConfig` and constants. */
function configValue(
  ts: typeof TypeScript,
  expression: TypeScript.Expression,
): TypeScript.Expression {
  const value = unwrapExpression(ts, expression);
  let inner: TypeScript.Expression | undefined;
  if (ts.isCallExpression(value) && isDefineConfig(ts, value.expression)) {
    inner = value.arguments.at(0);
  } else if (ts.isIdentifier(value)) {
    inner = constantValue(ts, value);
  }
  return inner ? configValue(ts, inner) : value;
}

function exportedConfig(
  ts: typeof TypeScript,
  sourceFile: TypeScript.SourceFile,
): TypeScript.Expression | undefined {
  const exportAssignment = sourceFile.statements.find(
    (statement): statement is TypeScript.ExportAssignment =>
      ts.isExportAssignment(statement) && !statement.isExportEquals,
  );
  return exportAssignment && configValue(ts, exportAssignment.expression);
}

function propertyName(
  ts: typeof TypeScript,
  property: TypeScript.ObjectLiteralElementLike,
): string | undefined {
  if (
    !ts.isPropertyAssignment(property) &&
    !ts.isShorthandPropertyAssignment(property)
  ) {
    return undefined;
  }
  const name = property.name;
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return undefined;
}

/** Whether `member` sets `key`, or may: the keys of a spread or computed member are unknown. */
function maySet(
  ts: typeof TypeScript,
  member: TypeScript.ObjectLiteralElementLike,
  key: string,
): boolean {
  const { name } = member;
  return !name || ts.isComputedPropertyName(name) || name.text === key;
}

function findProperty(
  ts: typeof TypeScript,
  object: TypeScript.ObjectLiteralExpression,
  key: string,
): TypeScript.ObjectLiteralElementLike | undefined {
  const properties = [...object.properties];
  const names = properties.map((property) => propertyName(ts, property));
  const index = names.lastIndexOf(key);
  const overridden = properties
    .slice(index + 1)
    .some((property) => ts.isSpreadAssignment(property));
  return index < 0 || overridden ? undefined : properties[index];
}

function findObject(
  ts: typeof TypeScript,
  root: TypeScript.ObjectLiteralExpression,
  path: ConfigPath,
): TypeScript.ObjectLiteralExpression | undefined {
  let current: TypeScript.ObjectLiteralExpression | undefined = root;
  for (const key of path) {
    const property: TypeScript.ObjectLiteralElementLike | undefined =
      current && findProperty(ts, current, key);
    if (!property || !ts.isPropertyAssignment(property)) {
      return undefined;
    }
    const value = unwrapExpression(ts, property.initializer);
    current = ts.isObjectLiteralExpression(value) ? value : undefined;
  }
  return current;
}

function isPlainLiteral(
  ts: typeof TypeScript,
  expression: TypeScript.Expression,
): boolean {
  const node = unwrapExpression(ts, expression);
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every(
      (element) => !ts.isSpreadElement(element) && isPlainLiteral(ts, element),
    );
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (property) =>
        ts.isPropertyAssignment(property) &&
        propertyName(ts, property) !== undefined &&
        isPlainLiteral(ts, property.initializer),
    );
  }
  if (ts.isPrefixUnaryExpression(node)) {
    return ts.isNumericLiteral(node.operand);
  }
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === "undefined")
  );
}

/** Whether the source of a plain literal holds comments, which text inside its strings is not. */
function holdsComments(context: SourceContext, node: TypeScript.Node): boolean {
  const { ts, sourceFile } = context;
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    node.getText(sourceFile),
  );
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      return true;
    }
    token = scanner.scan();
  }
  return false;
}

function refusal(
  context: SourceContext,
  change: ConfigChange,
  reason: string = NOT_A_LITERAL_REASON,
): CliError {
  const where = formatPath(change.path);
  const value = change.kind === "remove" ? undefined : change.value;
  let fix = `Edit ${where} in ${context.fileName} by hand`;
  if (change.kind === "remove") {
    fix = `Remove ${where} from ${context.fileName} by hand`;
  } else if (!isFunction(value)) {
    fix = `Set ${where} to ${JSON.stringify(value)} in ${context.fileName} by hand`;
  }
  return new CliError({
    title: `Cannot update ${where} in ${context.fileName}`,
    reason,
    fixes: [fix],
  });
}

function editFor(
  context: SourceContext,
  root: TypeScript.ObjectLiteralExpression,
  change: ConfigChange,
): SourceEdit {
  const { ts } = context;
  const parent = findObject(ts, root, change.path.slice(0, -1));
  const key = change.path[change.path.length - 1];
  const property = parent && findProperty(ts, parent, key);
  if (change.kind === "remove") {
    if (!parent || !property) throw refusal(context, change);
    const isSetAgain = parent.properties.some(
      (member) => member !== property && maySet(ts, member, key),
    );
    if (isSetAgain) throw refusal(context, change, SET_AGAIN_REASON);
    return removalEdit(context, parent, property);
  }
  const value: ValueSource = {
    serialized: printNode(toNode(change.value), context.indentation),
    string: isString(change.value) ? change.value : undefined,
  };
  if (property && ts.isPropertyAssignment(property)) {
    const later = parent.properties.slice(parent.properties.indexOf(property));
    if (later.slice(1).some((member) => maySet(ts, member, key))) {
      throw refusal(context, change, SET_AGAIN_REASON);
    }
    const node = unwrapExpression(ts, property.initializer);
    if (!isPlainLiteral(ts, node)) throw refusal(context, change);
    if (holdsComments(context, node)) {
      throw refusal(context, change, HOLDS_COMMENTS_REASON);
    }
    return replacementEdit(context, node, value);
  }
  if (change.kind === "add" && parent && !property) {
    return insertionEdit(context, parent, key, value);
  }
  throw refusal(context, change);
}

function parseSource(
  ts: typeof TypeScript,
  fileName: string,
  source: string,
): TypeScript.SourceFile {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

function configObject(
  ts: typeof TypeScript,
  sourceFile: TypeScript.SourceFile,
): TypeScript.ObjectLiteralExpression {
  const root = exportedConfig(ts, sourceFile);
  if (root && ts.isObjectLiteralExpression(root)) {
    return root;
  }
  if (root && (ts.isArrowFunction(root) || ts.isFunctionExpression(root))) {
    throw new CliError({ title: FUNCTION_BASED_TS_CONFIG_ERROR });
  }
  throw new CliError({
    title: `Cannot update ${sourceFile.fileName} automatically`,
    reason: UNSUPPORTED_EXPORT_REASON,
    fixes: [`Make the change in ${sourceFile.fileName} by hand`],
  });
}

/** What {@link rewriteConfigSource} needs to edit a configuration file in place. */
export interface ConfigSourceRewrite {
  fileName: string;
  source: string;
  indentation: string;
  /** The configuration the file holds before the command's changes. */
  loadCurrent: () => Promise<object>;
  /** The configuration the command wants the file to hold. */
  target: Partial<AntelopeConfig>;
}

/**
 * Returns `source` with only the values that differ between the evaluated
 * file and `target` edited in place; every other byte is kept. Throws a
 * {@link CliError} naming the value when the change falls on source that is
 * not a plain literal, such as an environment read, a constant or a call.
 */
export async function rewriteConfigSource(
  ts: typeof TypeScript,
  request: ConfigSourceRewrite,
): Promise<string> {
  configObject(ts, parseSource(ts, request.fileName, request.source));
  const current = await request.loadCurrent();
  const { target } = request;
  if (!isPlainObject(current) || !isPlainObject(target)) {
    throw new CliError({ title: FUNCTION_BASED_TS_CONFIG_ERROR });
  }
  const newline = request.source.includes("\r\n") ? "\r\n" : "\n";
  return diffConfig(current, target).reduce((text, change) => {
    const sourceFile = parseSource(ts, request.fileName, text);
    const context: SourceContext = {
      ts,
      sourceFile,
      fileName: request.fileName,
      indentation: request.indentation,
      newline,
    };
    const edit = editFor(context, configObject(ts, sourceFile), change);
    return `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`;
  }, request.source);
}
