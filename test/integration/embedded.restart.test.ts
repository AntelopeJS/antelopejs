import { expect } from "chai";

import { type AntelopeRuntime, createRuntime } from "../../src";
import {
  PING_INTERFACE,
  PING_INTERFACE_FILES,
  pingProvider,
  writeFiles,
} from "../helpers/embedded-modules";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";

const LOG_KEY = "__antelopeEmbeddedRestartLog";

describe("a runtime embedded in a host", () => {
  let root: string;
  let log: string[];
  let runtime: AntelopeRuntime;

  function embed(options: Parameters<typeof createRuntime>[0]) {
    return createRuntime({ projectFolder: root, ...options });
  }

  beforeEach(() => {
    root = makeTempDir("ajs-embedded-restart-");
    log = [];
    Reflect.set(globalThis, LOG_KEY, log);
    const slowStop = `exports.stop = async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  globalThis.${LOG_KEY}.push("stopped");
};`;
    writeFiles(root, {
      "package.json": { name: "host", version: "1.0.0" },
      ...PING_INTERFACE_FILES,
      ...pingProvider("p", "pong", slowStop),
    });
  });

  afterEach(async () => {
    await runtime.stop();
    Reflect.deleteProperty(globalThis, LOG_KEY);
    cleanupTempDir(root);
  });

  it("starts again only once a stop under way is done", async () => {
    runtime = embed({ modules: { p: { path: "p" } }, uses: [PING_INTERFACE] });
    await runtime.start();

    const stopping = runtime.stop();
    await runtime.start();
    expect(log).to.deep.equal(["stopped"]);
    await stopping;

    expect(runtime.isRunning).to.equal(true);
    expect(await runtime.use(PING_INTERFACE).Ping()).to.equal("pong");
  });

  it("is stopped when a second stop resolves", async () => {
    runtime = embed({ modules: { p: { path: "p" } } });
    await runtime.start();

    void runtime.stop();
    await runtime.stop();

    expect(log).to.deep.equal(["stopped"]);
  });
});
