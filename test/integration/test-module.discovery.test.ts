import { expect } from "chai";
import { symlinkSync } from "node:fs";
import path from "node:path";

import { TestModule } from "../../src";
import { moduleFiles, writeFiles } from "../helpers/embedded-modules";
import type { JsonValue } from "../helpers/json";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";

const LOG_KEY = "__antelopeTestModuleLog";
const LOG = `globalThis.${LOG_KEY}`;
const STORE = "@fixture/store";
const CLOCK = "@fixture/clock";

function interfaceFiles(name: string, dependencies = {}) {
  return moduleFiles(
    `node_modules/${name}`,
    `exports.Name = require("@antelopejs/interface-core").InterfaceFunction();`,
    { name, dependencies, antelopeJs: {} },
  );
}

/** The files of a module that provides `implemented`, each answering `name`. */
function provider(
  name: string,
  implemented: string[],
  { uses = [], test = "" }: { uses?: string[]; test?: string } = {},
) {
  return moduleFiles(
    name,
    `const { ImplementInterface } = require("@antelopejs/interface-core");
for (const provided of ${JSON.stringify(implemented)}.map((id) => require(id))) {
  exports.construct = () => { ImplementInterface(provided, { Name: async () => "${name}" }); };
}`,
    {
      dependencies: Object.fromEntries(
        [...implemented, ...uses].map((id) => [id, "^1.0.0"]),
      ),
      antelopeJs: { implements: implemented, test },
    },
  );
}

function local(folder: string, fields: Record<string, JsonValue> = {}) {
  return { source: { type: "local", path: folder }, ...fields };
}

describe("the tests that TestModule runs", () => {
  let root: string;
  let log: string[];

  function runTestsOfMine(
    modules: Record<string, JsonValue>,
    test: Record<string, JsonValue> = {},
  ): Promise<number> {
    writeFiles(root, {
      "mine/antelope.test.config.ts": `export default ${JSON.stringify({ name: "mine", modules, test })};`,
    });
    return TestModule(path.join(root, "mine"));
  }

  beforeEach(() => {
    root = makeTempDir("ajs-test-module-");
    log = [];
    Reflect.set(globalThis, LOG_KEY, log);
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, LOG_KEY);
    cleanupTempDir(root);
  });

  it("include an interface suite, against the module under test, though another provider is loaded", async () => {
    writeFiles(root, {
      ...interfaceFiles(STORE),
      [`node_modules/${STORE}/dist/tests/store.test.js`]: `it("suite", async () => { ${LOG}.push(await require("../../index.js").Name()); });`,
      ...provider("mine", [STORE], { test: "antelope.test.config.ts" }),
      ...provider("another", [STORE]),
    });

    const failures = await runTestsOfMine({
      another: local("../another"),
      mine: local("./"),
    });

    expect(failures).to.equal(0);
    expect(log).to.deep.equal(["mine"]);
  });

  it("run an interface suite with the bindings of the module under test", async () => {
    writeFiles(root, {
      ...interfaceFiles(CLOCK),
      ...interfaceFiles(STORE, { [CLOCK]: "^1.0.0" }),
      [`node_modules/${STORE}/dist/tests/store.test.js`]: `it("suite", async () => { ${LOG}.push(await require("${CLOCK}").Name()); });`,
      ...provider("mine", [STORE], {
        uses: [CLOCK],
        test: "antelope.test.config.ts",
      }),
      ...provider("first", [CLOCK]),
      ...provider("pinned", [CLOCK]),
    });

    const failures = await runTestsOfMine({
      first: local("../first"),
      pinned: local("../pinned"),
      mine: local("./", { importOverrides: { [CLOCK]: "pinned" } }),
    });

    expect(failures).to.equal(0);
    expect(log).to.deep.equal(["pinned"]);
  });

  it("include every file of a folder that holds broken links", async () => {
    const record = (name: string) =>
      `it("${name}", () => { ${LOG}.push("${name}"); });`;
    writeFiles(root, {
      ...provider("mine", [], { test: "antelope.test.config.ts" }),
      "mine/test/a.test.js": record("a"),
      "mine/test/z.test.js": record("z"),
    });
    for (const link of ["0", "m", "zz"]) {
      const target = path.join(root, "gone");
      symlinkSync(target, path.join(root, "mine", "test", link), "junction");
    }

    const failures = await runTestsOfMine({ mine: local("./") });

    expect(failures).to.equal(0);
    expect(log).to.have.members(["a", "z"]);
  });

  it("are found once through links that lead back to a folder above them", async () => {
    writeFiles(root, {
      ...provider("mine", [], { test: "antelope.test.config.ts" }),
      "mine/test/a.test.js": `it("a", () => { ${LOG}.push("a"); });`,
    });
    for (const link of ["loop", "other-loop"]) {
      symlinkSync(
        path.join(root, "mine"),
        path.join(root, "mine", "test", link),
        "junction",
      );
    }

    const failures = await runTestsOfMine({ mine: local("./") });

    expect(failures).to.equal(0);
    expect(log).to.deep.equal(["a"]);
  });

  it("come from an absolute test folder", async () => {
    writeFiles(root, {
      ...provider("mine", [], { test: "antelope.test.config.ts" }),
      "specs/a.test.js": `it("a", () => { ${LOG}.push("a"); });`,
    });

    const failures = await runTestsOfMine(
      { mine: local("./") },
      { folder: path.join(root, "specs") },
    );

    expect(failures).to.equal(0);
    expect(log).to.deep.equal(["a"]);
  });

  it("run with a second instance of the module, which finds the packages installed above it", async () => {
    writeFiles(root, {
      "node_modules/hoisted/index.js": `exports.name = "hoisted";`,
      ...moduleFiles(
        "mine",
        `exports.start = () => { ${LOG}.push(require("hoisted").name); };`,
        { antelopeJs: { test: "antelope.test.config.ts" } },
      ),
      "mine/test/a.test.js": `it("a", () => {});`,
    });

    const failures = await runTestsOfMine({
      one: local("./"),
      two: local("./"),
    });

    expect(failures).to.equal(0);
    expect(log).to.deep.equal(["hoisted", "hoisted"]);
  });
});
