import { expect } from "chai";
import fs from "node:fs/promises";

import launch, { type ModuleManager } from "../../src";
import {
  CORE_INTERFACE_NAME,
  createProject,
  type FixturePackage,
} from "../helpers/interface-project";

const STORE = "self-provided-store";
const ANSWERS_KEY = "__antelopeSelfProvidedAnswers";
const ANSWER_TIMEOUT_MS = 1000;

/** A package that declares an interface and implements it through a relative import. */
const STORE_PACKAGE: FixturePackage = {
  name: STORE,
  implementedInterfaces: [STORE],
  files: {
    "contract.js": `exports.Name = require(${JSON.stringify(CORE_INTERFACE_NAME)}).InterfaceFunction();`,
    "index.js": `
const { ImplementInterface } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
const contract = require("./contract.js");
exports.Name = contract.Name;
exports.construct = ({ name }) => { ImplementInterface(contract, { Name: () => name }); };
exports.destroy = () => {};
`,
  },
};

function caller(name: string): FixturePackage {
  return {
    name,
    dependencies: [STORE],
    files: {
      "index.js": `
const { Name } = require(${JSON.stringify(STORE)});
exports.construct = () => { global[${JSON.stringify(ANSWERS_KEY)}].set(${JSON.stringify(name)}, Name()); };
exports.destroy = () => {};
`,
    },
  };
}

describe("instances of a module that provides its own interface", () => {
  let manager: ModuleManager | undefined;
  let projectFolder = "";
  let answers: Map<string, Promise<string>>;

  const answerTo = (name: string) =>
    Promise.race([
      answers.get(name),
      new Promise((resolve) => setTimeout(resolve, ANSWER_TIMEOUT_MS, "none")),
    ]);

  beforeEach(() => {
    answers = new Map();
    Reflect.set(globalThis, ANSWERS_KEY, answers);
  });

  afterEach(async () => {
    await manager?.stopAll();
    await manager?.destroyAll();
    Reflect.deleteProperty(globalThis, ANSWERS_KEY);
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("each answer the modules bound to them", async function () {
    this.timeout(20000);
    const instance = (name: string) => ({
      source: { type: "local", path: `./${STORE}`, main: "index.js" },
      config: { name },
    });
    projectFolder = await createProject<object>(
      [STORE_PACKAGE, caller("use-a"), caller("use-b")],
      {
        "db-a": instance("a"),
        "db-b": instance("b"),
        "use-a": { importOverrides: { [STORE]: "db-a" } },
        "use-b": { importOverrides: { [STORE]: "db-b" } },
      },
    );

    manager = await launch(projectFolder);

    expect(await answerTo("use-a")).to.equal("a");
    expect(await answerTo("use-b")).to.equal("b");
  });
});
