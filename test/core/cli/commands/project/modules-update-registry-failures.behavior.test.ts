import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesLocksModule as moduleLocks,
  commandsProjectModulesUpdateCommand as cmdUpdate,
  commonModule as common,
} from "../../../../../src/cli";
import {
  cliUiModule as cliUi,
  commandModule as command,
  FAILURE_EXIT_CODE,
  getProcessUi,
} from "../../../../../src/core/output";
import { stubInterfaceCheck, stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
describe("project modules behavior: update-registry-failures", () => {
  beforeEach(() => {
    stubInterfaceCheck();
  });
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  beforeEach(() => {
    sinon.stub(moduleLocks, "refreshModuleLocks").resolves([]);
    sinon.stub(moduleLocks, "pruneModuleLocks").resolves([]);
  });

  it("fails without calling the modules up to date when npm view fails", async () => {
    sinon.stub(common, "readConfig").resolves({
      name: "proj",
      modules: {
        pkg: { source: { type: "package", package: "pkg", version: "1.0.0" } },
      },
    });
    stubLoadedConfig({
      modules: {
        pkg: { source: { type: "package", package: "pkg", version: "1.0.0" } },
      },
    });
    sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 1, stdout: "", stderr: "oops" });
    sinon.stub(cliUi, "warning");
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    const cmd = cmdUpdate();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project", "pkg"]);

    expect(summaryStub.firstCall.args[0].headline).to.equal(
      "Could not check 1 npm module",
    );
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });

  it("fails without calling the modules up to date when npm view throws", async () => {
    sinon.stub(common, "readConfig").resolves({
      name: "proj",
      modules: {
        pkg: { source: { type: "package", package: "pkg", version: "1.0.0" } },
      },
    });
    stubLoadedConfig({
      modules: {
        pkg: { source: { type: "package", package: "pkg", version: "1.0.0" } },
      },
    });
    sinon.stub(command, "ExecuteFile").callsFake(() => Promise.reject("boom"));
    sinon.stub(cliUi, "warning");
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    const cmd = cmdUpdate();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project", "pkg"]);

    expect(summaryStub.firstCall.args[0].headline).to.equal(
      "Could not check 1 npm module",
    );
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });

  for (const [flags, latest, headline] of [
    [
      [],
      "1.0.0",
      "Versions up to date (1 npm module checked), 1 module not checked",
    ],
    [
      ["--dry-run"],
      "2.0.0",
      "Dry run: 1 module can be updated, 1 module not checked · antelope.config.ts unchanged",
    ],
  ] as const) {
    it(`counts the module npm did not answer for in "${headline}"`, async () => {
      const modules = {
        a: { source: { type: "package", package: "a", version: "1.0.0" } },
        b: { source: { type: "package", package: "b", version: "1.0.0" } },
      } satisfies AntelopeConfig["modules"];
      sinon.stub(common, "readConfig").resolves({ name: "proj", modules });
      stubLoadedConfig({ modules });
      const lookup = sinon.stub(command, "ExecuteFile");
      lookup.onFirstCall().resolves({ code: 0, stdout: latest, stderr: "" });
      lookup.onSecondCall().resolves({ code: 1, stdout: "", stderr: "oops" });
      sinon.stub(cliUi, "warning");
      sinon.stub(getProcessUi(), "message");
      const summary = sinon.stub(getProcessUi(), "summary");

      await cmdUpdate().parseAsync([
        "node",
        "test",
        "--project",
        "/tmp/project",
        ...flags,
      ]);

      expect(summary.firstCall.args[0].headline).to.equal(headline);
      expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
    });
  }
});
