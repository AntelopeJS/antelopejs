import { expect } from "chai";
import path from "node:path";

import { commandsProjectModulesInstallCommand as cmdInstall } from "../../../../../../src/cli";
import { fakePrompts } from "../../../../../helpers/fake-prompts";
import { installFixture, MOD_A } from "./install-fixtures";

describe("project modules install behavior: sums up the added modules once", () => {
  const fixture = installFixture();

  it("sums up the added modules once", async () => {
    const { addStub, output } = fixture.stubUnresolvedImport([MOD_A]);
    fakePrompts();

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(addStub.calledOnce).to.equal(true);
    expect(
      output.message.getCalls().map((call) => call.args.slice(0, 2)),
    ).to.deep.equal([
      ["success", "Analyzed environment default"],
      ["warn", "1 unresolved import in default:"],
      ["success", "Checked interface versions in default"],
    ]);
    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline: "1 module added to antelope.config.ts",
      nextSteps: [
        {
          command: `ajs project dev --project ${path.resolve("/tmp/project")}`,
          description: "run the project with its new modules",
        },
      ],
    });
  });
});
