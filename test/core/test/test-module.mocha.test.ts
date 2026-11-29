import { expect } from "chai";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { CliError } from "../../../src/core/output";
import { testModuleModule as testModule } from "../../../src/core/test";
import { cleanupTempDir, makeTempDir, writeJson } from "../../helpers/temp";
import { expectInstanceOf } from "../cli/fixtures";

function writeModuleMocha(moduleRoot: string, source: string): string {
  const folder = path.join(moduleRoot, "node_modules", "mocha");
  writeJson(path.join(folder, "package.json"), {
    name: "mocha",
    version: "12.0.3",
    main: "index.js",
  });
  const entry = path.join(folder, "index.js");
  writeFileSync(entry, source);
  return entry;
}

function loadMochaFailure(moduleRoot: string): Error {
  try {
    testModule.testSteps.loadMocha(moduleRoot);
  } catch (error) {
    expectInstanceOf(error, Error);
    return error;
  }
  throw new Error("loadMocha returned a class");
}

describe("test-module loadMocha", () => {
  let moduleRoot: string;

  beforeEach(() => {
    moduleRoot = makeTempDir("ajs-module-mocha-");
  });

  afterEach(() => {
    cleanupTempDir(moduleRoot);
  });

  it("returns the mocha installed in the module before the one core finds", () => {
    const entry = writeModuleMocha(
      moduleRoot,
      "module.exports = class Mocha { addFile() {} run() {} };\n",
    );

    const Mocha = testModule.testSteps.loadMocha(moduleRoot);

    expect(Mocha).to.equal(require(entry));
  });

  it("refuses a mocha package that does not export the Mocha class", () => {
    const entry = writeModuleMocha(moduleRoot, "module.exports = {};\n");

    const failure = loadMochaFailure(moduleRoot);

    expectInstanceOf(failure, CliError);
    expect(failure.problem.title).to.equal(
      `${entry} does not export the Mocha class`,
    );
  });
});
