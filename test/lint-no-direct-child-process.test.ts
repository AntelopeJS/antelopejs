import { expect } from "chai";

import plugin, { type AstNode } from "../tools/lint/no-direct-child-process";

const literal = (value: string): AstNode => ({ type: "Literal", value });
const identifier = (name: string): AstNode => ({ type: "Identifier", name });
const member = (object: string, property: string): AstNode => ({
  type: "MemberExpression",
  computed: false,
  object: identifier(object),
  property: identifier(property),
});

function reports(callee: AstNode, argument: AstNode): number {
  let count = 0;
  const visitor = plugin.rules["no-direct-child-process"].create({
    filename: "src/x.ts",
    report: () => {
      count += 1;
    },
  });
  visitor.CallExpression({
    type: "CallExpression",
    callee,
    arguments: [argument],
  });
  return count;
}

describe("core-local/no-direct-child-process", () => {
  for (const name of ["child_process", "node:child_process"]) {
    it(`refuses require("${name}")`, () => {
      expect(reports(identifier("require"), literal(name))).to.equal(1);
    });
    it(`refuses process.getBuiltinModule("${name}")`, () => {
      expect(
        reports(member("process", "getBuiltinModule"), literal(name)),
      ).to.equal(1);
    });
  }

  it("allows other modules", () => {
    expect(reports(identifier("require"), literal("node:fs"))).to.equal(0);
    expect(
      reports(member("process", "getBuiltinModule"), literal("node:fs")),
    ).to.equal(0);
  });

  it("allows other calls named child_process", () => {
    expect(reports(identifier("load"), literal("child_process"))).to.equal(0);
  });

  it("allows the loader file", () => {
    let count = 0;
    const visitor = plugin.rules["no-direct-child-process"].create({
      filename: "/repo/src/core/output/child-process.ts",
      report: () => {
        count += 1;
      },
    });
    visitor.CallExpression({
      type: "CallExpression",
      callee: member("process", "getBuiltinModule"),
      arguments: [literal("node:child_process")],
    });
    expect(count).to.equal(0);
  });
});
