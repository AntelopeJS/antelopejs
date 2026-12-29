import { ReloadModule } from "@antelopejs/interface-core/modules";
import { expect } from "chai";
import assert from "node:assert/strict";
import path from "node:path";
import { inspect } from "node:util";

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

const SEEN_KEY = "__antelopeESModuleSeen";
const ES_MODULE = { type: "module" };

/** ES modules that call `Ping`, by how they load its interface. */
const CONSUMERS = [
  [
    "a static import",
    `import { Ping } from "${PING_INTERFACE}";
export const start = async () => { globalThis.${SEEN_KEY}.push(Ping()); };`,
  ],
  [
    "a dynamic import",
    `export const start = async () => {
  const { Ping } = await import("${PING_INTERFACE}");
  globalThis.${SEEN_KEY}.push(Ping());
};`,
  ],
  [
    "createRequire",
    `import { createRequire } from "node:module";
const { Ping } = createRequire(import.meta.url)("${PING_INTERFACE}");
export const start = async () => { globalThis.${SEEN_KEY}.push(Ping()); };`,
  ],
] as const;

/**
 * Where the modules of a test live: ts-node, which runs the tests, refuses to
 * `require` an ES module outside a `node_modules` folder.
 */
const MODULES_FOLDER = "node_modules";

/** The files of `files`, moved into the folder `folder`. */
function nestedIn(folder: string, files: Record<string, JsonValue>) {
  return Object.fromEntries(
    Object.entries(files).map(([file, content]) => [
      path.join(folder, file),
      content,
    ]),
  );
}

describe("ES module files of a module", () => {
  let root: string;
  let runtime: AntelopeRuntime;
  let seen: unknown[];

  function embed(...ids: string[]): AntelopeRuntime {
    return createRuntime({
      projectFolder: root,
      modules: Object.fromEntries(
        ids.map((id) => [id, { path: path.join(root, MODULES_FOLDER, id) }]),
      ),
    });
  }

  function writeModules(files: Record<string, JsonValue>): void {
    writeFiles(root, nestedIn(MODULES_FOLDER, files));
  }

  beforeEach(() => {
    root = makeTempDir("ajs-es-module-");
    seen = [];
    Reflect.set(globalThis, SEEN_KEY, seen);
  });

  afterEach(async () => {
    await runtime.stop();
    Reflect.deleteProperty(globalThis, SEEN_KEY);
    cleanupTempDir(root);
  });

  for (const [loader, source] of CONSUMERS) {
    const isRefused = process.versions.bun && loader !== "createRequire";
    it(`never wait on a nested copy of an interface loaded with ${loader}`, async () => {
      writeModules({
        ...pingProvider("p", "pong"),
        ...nestedIn("p", PING_INTERFACE_FILES),
        ...moduleFiles("consumer", source, {
          ...ES_MODULE,
          dependencies: { [PING_INTERFACE]: "^1.0.0" },
        }),
        ...nestedIn("consumer", PING_INTERFACE_FILES),
      });
      runtime = embed("p", "consumer");
      if (isRefused) {
        await assert.rejects(runtime.start(), (error) =>
          /cannot import '@fixture\/ping' on Bun.*createRequire/.test(
            inspect(error),
          ),
        );
        return;
      }
      await runtime.start();

      const waiting = new Promise((resolve) =>
        setTimeout(resolve, 1000, "no answer"),
      );
      expect(await Promise.race([seen[0], waiting])).to.equal("pong");
    });
  }

  for (const [loader, entry, manifest] of [
    ["import", 'import version from "./version.mjs";', ES_MODULE],
    ["require", 'const version = require("./version.mjs").default;', {}],
  ] as const) {
    it(`run their edited code after a reload when the entry loads them with ${loader}`, async () => {
      const main = (label: string) => `${entry}
globalThis.${SEEN_KEY}.push("${label} " + version);`;
      writeModules({
        ...moduleFiles("m", main("first"), manifest),
        "m/version.mjs": 'export default "v1";',
      });
      runtime = embed("m");
      await runtime.start();

      writeModules({ "m/index.js": main("second") });
      await ReloadModule("m");
      writeModules({ "m/version.mjs": 'export default "v2";' });
      await ReloadModule("m");

      expect(seen).to.deep.equal(["first v1", "second v1", "second v2"]);
    });
  }

  it("load once repaired when the entry threw at the first start", async () => {
    writeModules(moduleFiles("m", 'throw new Error("typo");', ES_MODULE));
    runtime = embed("m");
    await assert.rejects(runtime.start());

    writeModules({
      "m/index.js": `globalThis.${SEEN_KEY}.push("repaired");`,
    });
    await runtime.start();

    expect(seen).to.deep.equal(["repaired"]);
  });

  it("share the reloaded copy of a module that is its own interface", async function () {
    if (process.versions.bun) this.skip();
    const provider = (answer: string) =>
      `import { ImplementInterface, InterfaceFunction } from "@antelopejs/interface-core";
export const Ping = InterfaceFunction();
export const construct = () => { ImplementInterface({ Ping }, { Ping: async () => "${answer}" }); };`;
    const providerFiles = (answer: string) =>
      moduleFiles(PING_INTERFACE, provider(answer), {
        ...ES_MODULE,
        antelopeJs: { implements: [PING_INTERFACE] },
      });
    const dependent = { dependencies: { [PING_INTERFACE]: "^1.0.0" } };
    writeModules({
      ...providerFiles("v1"),
      ...moduleFiles(
        "importer",
        `import { Ping } from "${PING_INTERFACE}";
export const start = async () => { globalThis.${SEEN_KEY}.push(await Ping()); };`,
        { ...ES_MODULE, ...dependent },
      ),
      ...moduleFiles(
        "requirer",
        `const { Ping } = require("${PING_INTERFACE}");
exports.start = async () => { globalThis.${SEEN_KEY}.push(await Ping()); };`,
        dependent,
      ),
    });
    runtime = embed(PING_INTERFACE, "importer", "requirer");
    await runtime.start();

    writeModules(providerFiles("v2"));
    for (const id of [PING_INTERFACE, "importer", "requirer"]) {
      await ReloadModule(id);
    }

    expect(seen).to.deep.equal(["v1", "v1", "v2", "v2"]);
  });
});
