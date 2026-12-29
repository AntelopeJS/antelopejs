import { expect } from "chai";
import fs from "node:fs/promises";
import path from "node:path";
import sinon from "sinon";

import launch from "../../src";
import {
  ShutdownManager,
  getActiveShutdownManager,
} from "../../src/core/runtime";
import {
  CORE_INTERFACE_NAME,
  createProject,
} from "../helpers/interface-project";
import { waitForOrphanedFailure } from "../helpers/orphaned-failure";

interface TestGlobals {
  [STATE_KEY]?: RestartState;
}
const testGlobals: typeof globalThis & TestGlobals = globalThis;

const STATE_KEY = "__antelopeRestartStaleWork";
const MODULE_ID = "lingering";
const ORPHAN_TIMEOUT_MS = 8000;
const RESTART_TIMEOUT_MS = 8000;
const POLL_MS = 20;
const TEST_TIMEOUT_MS = 30000;

interface RestartState {
  constructed: number;
  started: number;
  holdSecondConstruct: Promise<void>;
}

/**
 * A module whose first `destroy` leaves work on a timer that resumes once its
 * generation is destroyed. The next generation's construction waits on
 * `holdSecondConstruct`, so the restart is still launching when that work fails.
 */
function moduleSource(): string {
  return `
const { ListModules } = require(${JSON.stringify(`${CORE_INTERFACE_NAME}/modules`)});
const state = global[${JSON.stringify(STATE_KEY)}];
exports.construct = async () => {
  state.constructed += 1;
  if (state.constructed === 2) {
    await state.holdSecondConstruct;
  }
};
exports.start = () => { state.started += 1; };
exports.stop = () => {};
exports.destroy = () => {
  if (state.constructed !== 1) {
    return;
  }
  setTimeout(async () => {
    await ListModules();
  }, 0);
};
`;
}

async function waitForStarts(
  state: RestartState,
  count: number,
): Promise<void> {
  const deadline = Date.now() + RESTART_TIMEOUT_MS;
  while (state.started < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

describe("a config restart in watch mode", () => {
  let projectFolder = "";

  afterEach(async () => {
    await getActiveShutdownManager()?.shutdown();
    sinon.restore();
    delete testGlobals[STATE_KEY];
    if (projectFolder) {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("keeps the dev process running when the destroyed generation's work fails mid-restart", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    let releaseSecondConstruct = (): void => {};
    const state: RestartState = {
      constructed: 0,
      started: 0,
      holdSecondConstruct: new Promise((resolve) => {
        releaseSecondConstruct = resolve;
      }),
    };
    testGlobals[STATE_KEY] = state;
    projectFolder = await createProject(
      [{ name: MODULE_ID, files: { "index.js": moduleSource() } }],
      { [MODULE_ID]: {} },
    );
    await launch(projectFolder, "default", { watch: true });
    const shutdown = sinon.spy(ShutdownManager.prototype, "shutdown");
    const exit = sinon.stub(process, "exit");

    const orphanedFailure = waitForOrphanedFailure(ORPHAN_TIMEOUT_MS);
    await fs.appendFile(
      path.join(projectFolder, "antelope.config.ts"),
      "// edited\n",
    );
    await orphanedFailure;
    releaseSecondConstruct();
    await waitForStarts(state, 2);

    expect(shutdown.calledWith(1)).to.equal(false);
    expect(exit.called).to.equal(false);
    expect(state.started).to.equal(2);
  });
});
