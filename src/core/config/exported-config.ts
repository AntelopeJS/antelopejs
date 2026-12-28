import type * as TypeScript from "typescript";

export function unwrapExpression(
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

/**
 * The value a configuration file exports by default, read through casts,
 * `defineConfig` and a constant.
 */
export function exportedConfig(
  ts: typeof TypeScript,
  sourceFile: TypeScript.SourceFile,
): TypeScript.Expression | undefined {
  const exportAssignment = sourceFile.statements.find(
    (statement): statement is TypeScript.ExportAssignment =>
      ts.isExportAssignment(statement) && !statement.isExportEquals,
  );
  return exportAssignment && configValue(ts, exportAssignment.expression);
}
