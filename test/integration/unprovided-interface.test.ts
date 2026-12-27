import { expect } from "chai";
import path from "node:path";

import { type AntelopeRuntime, createRuntime } from "../../src";
import {
  moduleFiles,
  PING_INTERFACE,
  PING_INTERFACE_FILES,
  writeFiles,
} from "../helpers/embedded-modules";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";

const ERRORS_KEY = "__antelopeUnprovidedInterfaceErrors";

describe("an optional interface that nothing provides", () => {
  let root: string;
  let runtime: AntelopeRuntime;
  let errors: string[];

  beforeEach(() => {
    root = makeTempDir("ajs-unprovided-");
    errors = [];
    Reflect.set(globalThis, ERRORS_KEY, errors);
  });

  afterEach(async () => {
    await runtime.stop();
    Reflect.deleteProperty(globalThis, ERRORS_KEY);
    cleanupTempDir(root);
  });

  it("rejects the calls of a subpath that a module loads after startup", async () => {
    const consumer = `
exports.start = async () => {
  const { Status } = require("${PING_INTERFACE}/status");
  await Status.read().catch((error) => globalThis.${ERRORS_KEY}.push(error.message));
};`;
    writeFiles(root, {
      ...PING_INTERFACE_FILES,
      [`node_modules/${PING_INTERFACE}/status.js`]: `const { InterfaceFunction } = require("@antelopejs/interface-core");
exports.Status = class { static read = InterfaceFunction(); };`,
      ...moduleFiles("consumer", consumer, {
        optionalDependencies: { [PING_INTERFACE]: "^1.0.0" },
      }),
    });
    runtime = createRuntime({
      projectFolder: root,
      modules: { consumer: { path: path.join(root, "consumer") } },
    });

    await runtime.start();

    expect(errors).to.have.length(1);
    expect(errors[0]).to.include(
      `Interface '${PING_INTERFACE}' has no provider`,
    );
  });
});
