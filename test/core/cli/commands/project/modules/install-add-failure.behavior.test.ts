import { expect } from "chai";

import { commandsProjectModulesInstallCommand as cmdInstall } from "../../../../../../src/cli";
import { fakePrompts } from "../../../../../helpers/fake-prompts";
import { installFixture, MOD_A } from "./install-fixtures";

describe("project modules install behavior: reports failure when add resolves with failed modules", () => {
  const fixture = installFixture();

  it("reports failure when add resolves with failed modules", async () => {
    const { addStub, output } = fixture.stubUnresolvedImport([MOD_A]);
    fakePrompts();
    addStub.resolves({ added: [], skipped: [], failed: ["modA"] });

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline: "0 modules added to antelope.config.ts, 1 failed",
      nextSteps: [],
    });
  });
});
