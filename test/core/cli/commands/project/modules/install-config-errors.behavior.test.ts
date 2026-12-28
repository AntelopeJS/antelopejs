import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
} from "../../../../../../src/cli";
import { cliUiModule as cliUi } from "../../../../../../src/core/output";
import { expectUnknownEnvironment } from "../../../../../helpers/cli-error";
import { installFixture } from "./install-fixtures";

describe("project modules install behavior: errors when project config is missing", () => {
  installFixture();

  it("rejects an unknown environment before reading the user configuration", async () => {
    sinon.stub(common, "readConfig").resolves({
      name: "proj",
      environments: { production: {} },
    });
    const userConfigStub = sinon.stub(common, "readUserConfig");
    sinon.stub(gitOps, "loadManifestFromGit");
    sinon.stub(cliUi, "info");

    await expectUnknownEnvironment(
      () =>
        cmdInstall().parseAsync([
          "node",
          "test",
          "--project",
          "/tmp/project",
          "--env",
          "staging",
        ]),
      "staging",
    );

    expect(userConfigStub.called).to.equal(false);
  });
});
