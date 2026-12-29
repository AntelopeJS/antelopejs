import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesUpdateCommand as cmdUpdate,
  commonModule as common,
} from "../../../../../src/cli";
import { getProcessUi } from "../../../../../src/core/output";
import { stubInterfaceCheck, stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
describe("project modules behavior: update-default-environment", () => {
  beforeEach(() => {
    stubInterfaceCheck();
  });
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("shows up to date when no npm modules are available to update", async () => {
    const modules = {
      git: {
        source: { type: "git", remote: "https://example.com/repo.git" },
      },
    } satisfies AntelopeConfig["modules"];
    sinon.stub(common, "readConfig").resolves({ name: "proj", modules });
    stubLoadedConfig({ modules });
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    const cmd = cmdUpdate();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(summaryStub.firstCall.args[0]).to.deep.include({
      headline: "Nothing to update: no module comes from npm",
      nextSteps: [],
    });
  });
});
