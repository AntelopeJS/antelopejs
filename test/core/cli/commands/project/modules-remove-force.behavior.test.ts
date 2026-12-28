import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commonModule as common,
  projectModulesRemoveCommand,
} from "../../../../../src/cli";
import { getProcessUi, stripAnsi } from "../../../../../src/core/output";
import { stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

function messageLines(stub: sinon.SinonStub): string[] {
  return stub
    .getCalls()
    .map((call) => stripAnsi(`${call.args[0]} ${call.args[1]}`));
}
describe("project modules behavior: remove-force", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("removes modules with force and writes config", async () => {
    const config: AntelopeConfig = {
      name: "proj",
      modules: {
        foo: { source: { type: "package", package: "foo", version: "1.0.0" } },
      },
    };
    sinon.stub(common, "readConfig").resolves(config);
    const writeStub = sinon.stub(common, "writeConfig").resolves();
    stubLoadedConfig({ modules: { foo: {} } });
    const messageStub = sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");

    await projectModulesRemoveCommand(["foo", "missing"], {
      project: "/tmp/project",
      force: true,
    });

    expect(writeStub.calledOnce).to.equal(true);
    expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
    expect(messageLines(messageStub)).to.deep.equal([
      "success Removed foo",
      "skip Skipped missing: not in the project",
    ]);
  });
});
