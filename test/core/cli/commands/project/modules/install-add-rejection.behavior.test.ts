import { expect } from "chai";

import { commandsProjectModulesInstallCommand as cmdInstall } from "../../../../../../src/cli";
import { fakePrompts } from "../../../../../helpers/fake-prompts";
import { rejectionOf } from "../../../fixtures";
import { installFixture, MOD_A } from "./install-fixtures";

describe("project modules install behavior: lets a failing add reach the error boundary", () => {
  const fixture = installFixture();

  it("lets a failing add reach the error boundary", async () => {
    const { addStub, output } = fixture.stubUnresolvedImport([MOD_A]);
    fakePrompts();
    addStub.rejects(new Error("install failed"));

    const failure = await rejectionOf(
      cmdInstall().parseAsync(["node", "test", "--project", "/tmp/project"]),
    );

    expect(String(failure)).to.include("install failed");
    expect(output.summary.called).to.equal(false);
  });
});
