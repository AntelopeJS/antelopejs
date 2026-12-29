import type { ModuleSourcePackage } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import type { ExpandedModuleConfig } from "../../src/core/config";
import { checkOutdatedModules } from "../../src/core/modules";
import {
  cliUiModule as cliUi,
  commandModule as command,
} from "../../src/core/output";
import { isProcessAlive } from "../../src/utils";
import { installHangingNpm, readPid, waitFor } from "../helpers/hanging-npm";

const CANCELLED_CHECK_BUDGET_MS = 1000;

function packageModules() {
  const source: ModuleSourcePackage = {
    type: "package",
    package: "mod-a",
    version: "1.0.0",
  };
  return {
    "mod-a": { source, config: {}, importOverrides: [], disabledExports: [] },
  } satisfies Record<string, ExpandedModuleConfig>;
}

describe("version-checker cancellation", () => {
  beforeEach(() => {
    sinon.stub(cliUi, "info");
  });

  afterEach(() => {
    sinon.restore();
  });

  it("stops waiting for the registry and reports nothing once cancelled", async () => {
    const controller = new AbortController();
    sinon.stub(command, "ExecuteFile").returns(new Promise(() => {}));
    const warnStub = sinon.stub(cliUi, "warning");

    const pending = checkOutdatedModules(packageModules(), controller.signal);
    controller.abort();

    expect((await pending).outdated).to.deep.equal([]);
    expect(warnStub.called).to.equal(false);
  });

  it("does not look anything up when cancelled before it starts", async () => {
    const controller = new AbortController();
    const execStub = sinon.stub(command, "ExecuteFile");
    controller.abort();

    const { outdated: result } = await checkOutdatedModules(
      packageModules(),
      controller.signal,
    );

    expect(result).to.deep.equal([]);
    expect(execStub.called).to.equal(false);
  });

  it("starts none of the lookups still waiting for a place once cancelled", async () => {
    const controller = new AbortController();
    const answers: (() => void)[] = [];
    const execStub = sinon.stub(command, "ExecuteFile").callsFake(
      () =>
        new Promise((resolve) => {
          answers.push(() =>
            resolve({ code: 0, stdout: "1.0.0\n", stderr: "" }),
          );
        }),
    );
    const modules = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `mod-${index}`,
        packageModules()["mod-a"],
      ]),
    );

    const pending = checkOutdatedModules(modules, controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await pending;
    for (const answer of answers) {
      answer();
    }
    await new Promise((resolve) => setImmediate(resolve));

    expect(execStub.callCount).to.equal(5);
  });

  it("terminates the lookups it started and returns at once", async function () {
    if (process.platform === "win32") {
      this.skip();
    }
    sinon.stub(cliUi, "warning");
    const registryClient = await installHangingNpm();
    const controller = new AbortController();
    let lookupPid: number | undefined;

    try {
      const pending = checkOutdatedModules(packageModules(), controller.signal);
      lookupPid = await waitFor(() => readPid(registryClient.pidFile));
      const cancelledAt = Date.now();
      controller.abort();

      expect((await pending).outdated).to.deep.equal([]);
      expect(Date.now() - cancelledAt).to.be.below(CANCELLED_CHECK_BUDGET_MS);
      const startedPid = lookupPid;
      await waitFor(async () =>
        isProcessAlive(startedPid) ? undefined : true,
      );
    } finally {
      if (lookupPid !== undefined && isProcessAlive(lookupPid)) {
        process.kill(lookupPid, "SIGKILL");
      }
      await registryClient.restore();
    }
  });
});
