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

const CALLS_KEY = "__antelopeSharedFolderCalls";
const STORE = "node_modules/.pnpm/p@1.0.0/node_modules";
const DEPENDENCIES = { [PING_INTERFACE]: "^1.0.0" };

const PROVIDER = `const { ImplementInterface } = require("@antelopejs/interface-core");
exports.construct = ({ name }) => {
  ImplementInterface(require("${PING_INTERFACE}"), {
    Ping: async () => require("./answer").answer(name),
  });
};`;

const CONSUMER = `exports.start = () => {
  globalThis.${CALLS_KEY}.push(() => require("${PING_INTERFACE}").Ping());
};`;

/** `p` is installed as pnpm installs a package, its dependency beside it. */
const FILES = {
  "package.json": { name: "host", version: "1.0.0" },
  ...PING_INTERFACE_FILES,
  ...moduleFiles("c", CONSUMER, { dependencies: DEPENDENCIES }),
  ...moduleFiles(`${STORE}/p`, PROVIDER, {
    name: "p",
    dependencies: DEPENDENCIES,
    antelopeJs: { implements: [PING_INTERFACE] },
  }),
  [`${STORE}/p/answer.js`]: `exports.answer = require("suffix");`,
  ...moduleFiles(
    `${STORE}/suffix`,
    `module.exports = (name) => name + " answers";`,
    { name: "suffix" },
  ),
};

describe("two runtimes on one project folder", () => {
  let root: string;
  let calls: (() => Promise<string>)[];
  let runtimes: AntelopeRuntime[];

  const startRuntime = async (name: string): Promise<AntelopeRuntime> => {
    const runtime = createRuntime({
      projectFolder: root,
      modules: {
        p: { path: path.join(STORE, "p"), config: { name } },
        c: { path: "c" },
      },
      uses: [PING_INTERFACE],
    });
    runtimes.push(runtime);
    await runtime.start();
    return runtime;
  };

  beforeEach(() => {
    root = makeTempDir("ajs-shared-folder-");
    writeFiles(root, FILES);
    calls = [];
    runtimes = [];
    Reflect.set(globalThis, CALLS_KEY, calls);
  });

  afterEach(async () => {
    await Promise.allSettled(runtimes.map((runtime) => runtime.stop()));
    Reflect.deleteProperty(globalThis, CALLS_KEY);
    cleanupTempDir(root);
  });

  const ask = (index: number) =>
    Promise.all([runtimes[index].use(PING_INTERFACE).Ping(), calls[index]()]);

  it("answer their own calls", async () => {
    await startRuntime("first");
    await startRuntime("second");

    expect(await ask(0)).to.deep.equal(["first answers", "first answers"]);
    expect(await ask(1)).to.deep.equal(["second answers", "second answers"]);
  });

  for (const [stopped, kept, answer] of [
    [0, 1, "second answers"],
    [1, 0, "first answers"],
  ] as const) {
    it(`keep the calls of runtime ${kept} answered once runtime ${stopped} stops`, async () => {
      await startRuntime("first");
      await startRuntime("second");

      await runtimes[stopped].stop();

      expect(await ask(kept)).to.deep.equal([answer, answer]);
    });
  }

  it("keep answering when a third starts after one stops", async () => {
    const first = await startRuntime("first");
    await startRuntime("second");
    await first.stop();
    const third = await startRuntime("third");
    expect(await ask(2)).to.deep.equal(["third answers", "third answers"]);

    await third.stop();

    expect(await ask(1)).to.deep.equal(["second answers", "second answers"]);
  });
});
