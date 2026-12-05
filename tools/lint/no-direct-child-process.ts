const NAMES: readonly unknown[] = ["child_process", "node:child_process"];

/** The one file that loads `node:child_process`, behind `HiddenChildProcess`. */
const LOADER_FILE = "src/core/output/child-process.ts";

const MESSAGE =
  "Start processes through loadChildProcess() from src/core/output, which hides their console window on Windows.";

export interface AstNode {
  type: string;
  value?: unknown;
  name?: string;
  computed?: boolean;
  callee?: AstNode;
  arguments?: readonly AstNode[];
  object?: AstNode;
  property?: AstNode;
}

export interface RuleContext {
  filename: string;
  report(descriptor: { node: AstNode; message: string }): void;
}

function isMember(callee: AstNode, object: string, property: string): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.object?.type === "Identifier" &&
    callee.object.name === object &&
    callee.computed !== true &&
    callee.property?.name === property
  );
}

function loadsModule(callee: AstNode): boolean {
  return (
    (callee.type === "Identifier" && callee.name === "require") ||
    isMember(callee, "process", "getBuiltinModule") ||
    isMember(callee, "module", "require")
  );
}

/** Refuses `require("child_process")` and `process.getBuiltinModule("child_process")`, with or without the `node:` prefix. */
const rule = {
  create(context: RuleContext) {
    const isLoader = context.filename.endsWith(LOADER_FILE);
    return {
      CallExpression(node: AstNode): void {
        const argument = node.arguments?.[0];
        if (
          !isLoader &&
          node.callee &&
          loadsModule(node.callee) &&
          argument?.type === "Literal" &&
          NAMES.includes(argument.value)
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};

export default {
  meta: { name: "core-local" },
  rules: { "no-direct-child-process": rule },
};
