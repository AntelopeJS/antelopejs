import { expect } from "chai";
import { execFileSync } from "node:child_process";

import { type AntelopeRuntime, createRuntime } from "../../src";
import {
  moduleFiles,
  PING_INTERFACE,
  PING_INTERFACE_FILES,
  pingProvider,
  writeFiles,
} from "../helpers/embedded-modules";
import { cleanupTempDir, listTempEntries, makeTempDir } from "../helpers/temp";

const ANSWERS_KEY = "__antelopeReadOnlyInstallAnswers";
const COPIES_PREFIX = "ajs-instance-copies-";

describe("a runtime embedded in a host whose install may not be written", () => {
  let root: string;
  let answers: Record<string, string>;
  let runtime: AntelopeRuntime | undefined;

  beforeEach(function () {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      this.skip();
    }
    root = makeTempDir("ajs-read-only-");
    answers = {};
    Reflect.set(globalThis, ANSWERS_KEY, answers);
  });

  afterEach(async () => {
    await runtime?.stop();
    runtime = undefined;
    Reflect.deleteProperty(globalThis, ANSWERS_KEY);
    if (root) {
      execFileSync("chmod", ["-R", "u+w", root]);
      cleanupTempDir(root);
    }
  });

  it("binds each consumer to its own provider, and deletes the copies it made elsewhere", async () => {
    const consumer = (name: string) =>
      moduleFiles(
        name,
        `const ping = require("${PING_INTERFACE}");
exports.construct = async (config) => {
  globalThis.${ANSWERS_KEY}[typeof config === "string" ? config : "${name}"] = ping.shared.name + " " + (await ping.Ping());
};`,
        { dependencies: { [PING_INTERFACE]: "^1.0.0" } },
      );
    writeFiles(root, {
      "package.json": { name: "host", version: "1.0.0" },
      ...PING_INTERFACE_FILES,
      "node_modules/@fixture/ping/index.js": `${PING_INTERFACE_FILES["node_modules/@fixture/ping/index.js"]}
exports.shared = require("shared");`,
      "node_modules/shared/package.json": { name: "shared", version: "1.0.0" },
      "node_modules/shared/index.js": 'exports.name = "shared";',
      ...pingProvider("one", "from one"),
      ...pingProvider("two", "from two"),
      ...consumer("first"),
      ...consumer("second"),
    });
    execFileSync("chmod", ["-R", "a-w", root]);
    const before = listTempEntries(COPIES_PREFIX);
    const pinnedTo = (provider: string) => ({
      importOverrides: [{ interface: PING_INTERFACE, source: provider }],
    });

    runtime = createRuntime({
      projectFolder: root,
      modules: {
        one: { path: "one" },
        two: { path: "two" },
        first: { path: "first", ...pinnedTo("one") },
        second: { path: "second", ...pinnedTo("two") },
        again: { path: "second", ...pinnedTo("two"), config: "again" },
      },
    });
    await runtime.start();
    expect(answers).to.deep.equal({
      first: "shared from one",
      second: "shared from two",
      again: "shared from two",
    });

    await runtime.stop();
    expect(listTempEntries(COPIES_PREFIX)).to.deep.equal(before);
  });
});
