import { LoadModule } from "@antelopejs/interface-core/modules";
import { expect } from "chai";
import assert from "node:assert/strict";
import path from "node:path";

import { type AntelopeRuntime, createRuntime } from "../../src";
import {
  moduleFiles,
  PING_INTERFACE,
  PING_INTERFACE_FILES,
  pingProvider,
  writeFiles,
} from "../helpers/embedded-modules";
import type { JsonValue } from "../helpers/json";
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

const ALONE_INTERFACE = "@fixture/alone";
const CALLS_KEY = "__antelopeStandaloneCalls";

function standaloneFiles(manifest: Record<string, JsonValue> = {}) {
  const ping = `node_modules/${PING_INTERFACE}`;
  const alone = `node_modules/${ALONE_INTERFACE}`;
  const proxy = `require("@antelopejs/interface-core").InterfaceFunction()`;
  return {
    ...PING_INTERFACE_FILES,
    [`${ping}/wrapped.js`]: `const { Hidden } = require("./hidden");
exports.wrapped = () => Hidden();`,
    [`${ping}/hidden.js`]: `exports.Hidden = ${proxy};`,
    [`${ping}/late.js`]: `exports.late = () => require("./lazy").Lazy();`,
    [`${ping}/lazy.js`]: `exports.Lazy = ${proxy};`,
    [`${alone}/package.json`]: {
      name: ALONE_INTERFACE,
      version: "1.0.0",
      main: "index.js",
      antelopeJs: { standalone: true },
      ...manifest,
    },
    [`${alone}/index.js`]: `const ping = require("${PING_INTERFACE}");
exports.calls = [
  () => ping.Ping(),
  require("${PING_INTERFACE}/wrapped").wrapped,
  require("${PING_INTERFACE}/late").late,
];`,
    ...moduleFiles(
      "consumer",
      `globalThis.${CALLS_KEY}.push(...require("${ALONE_INTERFACE}").calls);`,
      { dependencies: { [ALONE_INTERFACE]: "^1.0.0" } },
    ),
  };
}

describe("a standalone interface built on an interface no module declares", () => {
  let root: string;
  let runtime: AntelopeRuntime;
  let calls: (() => Promise<string>)[];

  beforeEach(() => {
    root = makeTempDir("ajs-standalone-");
    calls = [];
    Reflect.set(globalThis, CALLS_KEY, calls);
    runtime = createRuntime({
      projectFolder: root,
      modules: { consumer: { path: path.join(root, "consumer") } },
    });
  });

  afterEach(async () => {
    await runtime.stop();
    Reflect.deleteProperty(globalThis, CALLS_KEY);
    cleanupTempDir(root);
  });

  for (const [relation, manifest] of [
    ["lists", { dependencies: { [PING_INTERFACE]: "^1.0.0" } }],
    ["imports without listing it", {}],
  ] as const) {
    it(`rejects the calls on the one it ${relation} when nothing provides it`, async () => {
      writeFiles(root, standaloneFiles(manifest));
      await runtime.start();

      expect(calls).to.have.length(3);
      for (const call of calls) {
        await assert.rejects(call(), /'@fixture\/ping' has no provider/);
      }
    });
  }

  it("reaches a provider that loads after it", async () => {
    writeFiles(root, { ...standaloneFiles(), ...pingProvider("p", "pong") });
    await runtime.start();

    const source = { type: "local", path: path.join(root, "p") } as const;
    await LoadModule("p", { source });

    expect(await calls[0]()).to.equal("pong");
  });
});
