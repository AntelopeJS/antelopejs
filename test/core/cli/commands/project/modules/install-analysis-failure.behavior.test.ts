import { expect } from "chai";
import sinon from "sinon";

import { commandsProjectModulesInstallCommand as cmdInstall } from "../../../../../../src/cli";
import { captureCliError } from "../../../../../helpers/cli-error";
import { installFixture } from "./install-fixtures";

describe("project modules install behavior: fails without exiting the process when dependency analysis fails", () => {
  const fixture = installFixture();

  it("fails without exiting the process when dependency analysis fails", async () => {
    const { moduleLoad, output } = fixture.stubUnresolvedImport([]);
    moduleLoad.rejects(new Error("load failed"));
    const exitStub = sinon.stub(process, "exit");

    const cliError = await captureCliError(() =>
      cmdInstall().parseAsync(["node", "test", "--project", "/tmp/project"]),
    );

    expect(cliError.problem).to.deep.include({
      title: "Could not analyze environment default",
      reason: "load failed",
    });
    expect(output.message.called).to.equal(false);
    expect(output.summary.called).to.equal(false);
    expect(exitStub.called).to.equal(false);
  });
});
