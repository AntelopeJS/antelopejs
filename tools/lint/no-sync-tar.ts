const MESSAGE =
  "Unpack with tar's asynchronous API: UnpackSync, which tar's sync option selects, never ends its stream after a failing entry (GHSA-25mm-r35j-6hgm), and tar 7 has no fix.";

const SYNC_CLASS = "UnpackSync";

interface AstNode {
  type: string;
  name?: string;
  value?: unknown;
  computed?: boolean;
  source?: AstNode;
  specifiers?: readonly AstNode[];
  imported?: AstNode;
  local?: AstNode;
  callee?: AstNode;
  arguments?: readonly AstNode[];
  object?: AstNode;
  property?: AstNode;
  properties?: readonly AstNode[];
  key?: AstNode;
}

interface RuleContext {
  report(descriptor: { node: AstNode; message: string }): void;
}

/** Whether an identifier or a string literal, as an import specifier or a property key holds it, spells `name`. */
function spells(node: AstNode | undefined, name: string): boolean {
  return node?.type === "Identifier"
    ? node.name === name
    : node?.value === name;
}

function hasSyncKey(argument: AstNode): boolean {
  return (
    argument.type === "ObjectExpression" &&
    (argument.properties ?? []).some(
      (property) =>
        property.type === "Property" &&
        property.computed !== true &&
        spells(property.key, "sync"),
    )
  );
}

/**
 * Refuses, in a file that imports from `tar`, an import of `UnpackSync`, a
 * `<tar namespace>.UnpackSync` access, and a call or `new` of a name imported
 * from `tar` that passes an object with a `sync` key.
 */
const rule = {
  create(context: RuleContext) {
    const tarNames = new Set<string | undefined>();
    const reportSyncArguments = (node: AstNode): void => {
      const callee = node.callee;
      const bound =
        callee?.type === "MemberExpression" ? callee.object : callee;
      if (bound?.type !== "Identifier" || !tarNames.has(bound.name)) {
        return;
      }
      if ((node.arguments ?? []).some(hasSyncKey)) {
        context.report({ node, message: MESSAGE });
      }
    };
    return {
      ImportDeclaration(node: AstNode): void {
        if (node.source?.value !== "tar") {
          return;
        }
        for (const specifier of node.specifiers ?? []) {
          const local = specifier.local?.name;
          if (local !== undefined) {
            tarNames.add(local);
          }
          if (spells(specifier.imported, SYNC_CLASS)) {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
      MemberExpression(node: AstNode): void {
        if (
          node.object?.type === "Identifier" &&
          tarNames.has(node.object.name) &&
          node.computed !== true &&
          node.property?.name === SYNC_CLASS
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
      CallExpression: reportSyncArguments,
      NewExpression: reportSyncArguments,
    };
  },
};

export default {
  meta: { name: "core-tar" },
  rules: { "no-sync-tar": rule },
};
