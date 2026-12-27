import { MODULE_CONTEXT_INVALIDATED_CODE } from "@antelopejs/interface-core";
import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";

import launch, { type ModuleManager } from "../../src";
import {
  ShutdownManager,
  createLoaderContext,
  getActiveShutdownManager,
  reloadWatchedModule,
} from "../../src/core/runtime";
import { ModuleState } from "../../src/types";

interface TestGlobals {
  [STATE_KEY]?: FailedReloadState;
}
const testGlobals: typeof globalThis & TestGlobals = globalThis;

const STATE_KEY = "__antelopeFailedReload";
const CORE_INTERFACE_NAME = "@antelopejs/interface-core";
const MODULE_ID = "fragile";
const ORPHAN_DELAY_MS = 50;
const ORPHAN_TIMEOUT_MS = 5000;
const RELOAD_TIMEOUT_MS = 8000;
const POLL_MS = 20;
const TEST_TIMEOUT_MS = 20000;

interface FailedReloadState {
  brokenLoads: number;
  constructed: number;
  failNextConstruct: boolean;
}

/**
 * A module whose construction can be made to fail, the way a page missing a
 * required option makes it fail, after it started work it never gets to
 * cancel: that work resumes once its generation is destroyed.
 */
function moduleSource(): string {
  return `
const { ListModules } = require(${JSON.stringify(`${CORE_INTERFACE_NAME}/modules`)});
const state = global[${JSON.stringify(STATE_KEY)}];
exports.construct = async () => {
  if (state.failNextConstruct) {
    setTimeout(async () => {
      await ListModules();
    }, ${ORPHAN_DELAY_MS});
    throw new Error("page is missing a required option");
  }
  state.constructed += 1;
};
exports.start = () => {};
exports.stop = () => {};
exports.destroy = () => {};
`;
}

/** Source that fails to load, once it has told the test it was read. */
const BROKEN_SOURCE = `
global[${JSON.stringify(STATE_KEY)}].brokenLoads += 1;
throw new Error("typo in this edit");
`;

async function waitUntil(isDone: () => boolean): Promise<void> {
  const deadline = Date.now() + RELOAD_TIMEOUT_MS;
  while (!isDone()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the watcher to reload the module");
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function createProject(): Promise<string> {
  const projectFolder = await fs.mkdtemp(
    path.join(os.tmpdir(), "ajs-failed-reload-"),
  );
  const moduleFolder = path.join(projectFolder, MODULE_ID);
  await fs.mkdir(path.join(moduleFolder, "node_modules", "@antelopejs"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(moduleFolder, "package.json"),
    JSON.stringify({
      name: MODULE_ID,
      version: "1.0.0",
      main: "index.js",
      dependencies: { [CORE_INTERFACE_NAME]: "*" },
    }),
  );
  await fs.writeFile(path.join(moduleFolder, "index.js"), moduleSource());
  await fs.symlink(
    path.dirname(require.resolve(`${CORE_INTERFACE_NAME}/package.json`)),
    path.join(moduleFolder, "node_modules", CORE_INTERFACE_NAME),
    "dir",
  );
  const modules = {
    [MODULE_ID]: {
      source: { type: "local", path: `./${MODULE_ID}`, main: "index.js" },
    },
  };
  await fs.writeFile(
    path.join(projectFolder, "antelope.config.ts"),
    `export default ${JSON.stringify({ name: "failed-reload-test", modules })};\n`,
  );
  return projectFolder;
}

async function reloadModule(
  manager: ModuleManager,
  projectFolder: string,
): Promise<void> {
  const loaderContext = await createLoaderContext({
    projectFolder,
    cacheFolder: path.join(projectFolder, ".cache"),
  });
  await reloadWatchedModule(manager, MODULE_ID, loaderContext);
}

/** Resolves once the destroyed generation's work has failed unhandled. */
function waitForOrphanedFailure(): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      process.off("unhandledRejection", onRejection);
      reject(new Error("The destroyed generation's work never failed"));
    }, ORPHAN_TIMEOUT_MS);
    const onRejection: NodeJS.UnhandledRejectionListener = (reason) => {
      if (!(
        reason instanceof Error &&
        "code" in reason &&
        reason.code === MODULE_CONTEXT_INVALIDATED_CODE
      )) {
        return;
      }
      clearTimeout(deadline);
      process.off("unhandledRejection", onRejection);
      setTimeout(resolve, POLL_MS);
    };
    process.on("unhandledRejection", onRejection);
  });
}

describe("a module that fails to reload in watch mode", () => {
  let manager: ModuleManager | undefined;
  let projectFolder = "";

  afterEach(async () => {
    sinon.restore();
    if (manager) {
      await manager.stopAll();
      await manager.destroyAll();
      manager = undefined;
    }
    await getActiveShutdownManager()?.shutdown();
    delete testGlobals[STATE_KEY];
    if (projectFolder) {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("keeps the dev process running, and reloads the module on the next change", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    const state: FailedReloadState = {
      brokenLoads: 0,
      constructed: 0,
      failNextConstruct: false,
    };
    testGlobals[STATE_KEY] = state;
    projectFolder = await createProject();
    manager = await launch(projectFolder, "default", { watch: true });
    const shutdown = sinon.spy(ShutdownManager.prototype, "shutdown");
    sinon.stub(process, "exit");

    state.failNextConstruct = true;
    const orphanedFailure = waitForOrphanedFailure();
    const reloadFailure = await reloadModule(manager, projectFolder).catch(
      (error: unknown) => {
        assert.ok(error instanceof Error);
        return error;
      },
    );
    await orphanedFailure;

    expect(reloadFailure).to.be.instanceOf(AggregateError);
    expect(shutdown.called).to.equal(false);

    state.failNextConstruct = false;
    await reloadModule(manager, projectFolder);

    expect(state.constructed).to.equal(2);
    expect(manager.getLoadedModuleEntry(MODULE_ID)?.module.state).to.equal(
      ModuleState.Active,
    );
  });

  it("reloads the module when the edit that broke it is reverted", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    const state: FailedReloadState = {
      brokenLoads: 0,
      constructed: 0,
      failNextConstruct: false,
    };
    testGlobals[STATE_KEY] = state;
    projectFolder = await createProject();
    const running = await launch(projectFolder, "default", { watch: true });
    manager = running;
    const sourcePath = path.join(projectFolder, MODULE_ID, "index.js");

    await fs.writeFile(sourcePath, BROKEN_SOURCE);
    await waitUntil(() => state.brokenLoads === 1);
    await fs.writeFile(sourcePath, moduleSource());

    const isActive = () =>
      running.getLoadedModuleEntry(MODULE_ID)?.module.state ===
      ModuleState.Active;
    await waitUntil(() => state.constructed === 2 && isActive());
    expect(isActive()).to.equal(true);
  });
});
