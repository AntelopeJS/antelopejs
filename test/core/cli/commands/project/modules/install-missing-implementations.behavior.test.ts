import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
} from "../../../../../../src/cli";
import { DownloaderRegistry } from "../../../../../../src/core/downloaders";
import {
  ModuleCache,
  ModuleManifest,
} from "../../../../../../src/core/modules";
import { cliUiModule as cliUi } from "../../../../../../src/core/output";
import { moduleManifest, stubLoadedConfig } from "../../../fixtures";
import { installFixture, MOD_A, stubTaskOutput } from "./install-fixtures";

describe("project modules install behavior: warns when no modules are found for an unresolved import", () => {
  const fixture = installFixture();

  it("warns when no modules are found for an unresolved import", async () => {
    const baseConfig: AntelopeConfig = {
      name: "proj",
      modules: {
        app: { source: { type: "package", package: "app", version: "1.0.0" } },
      },
    };

    sinon.stub(common, "readConfig").resolves(baseConfig);
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon.stub(common, "displayNonDefaultGitWarning").returns();
    sinon.stub(gitOps, "loadManifestFromGit").resolves({
      interfaces: {
        [fixture.ifaceName]: "test-iface",
        [fixture.ifaceName2]: "test-iface2",
      },
      starredInterfaces: [],
      templates: [],
    });

    stubLoadedConfig({
      modules: {
        app: { source: { type: "package", package: "app", version: "1.0.0" } },
      },
    });

    sinon.stub(ModuleCache.prototype, "load").resolves();

    const fakeManifest = moduleManifest({
      manifest: { dependencies: { [fixture.ifaceName]: "^1.0.0" } },
      implements: [],
      folder: fixture.tempModuleDir,
    });
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([fakeManifest]);

    sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));
    sinon.stub(gitOps, "loadInterfaceFromGit").resolves(undefined);

    const warnStub = sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "error");

    stubTaskOutput();

    const cmd = cmdInstall();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(warnStub.called).to.equal(true);
  });

  it("adds a module for an interface whose only provider disables its export", async () => {
    const { addStub } = fixture.stubUnresolvedImport(
      [MOD_A],
      fixture.ifaceName,
      undefined,
      [fixture.ifaceName],
    );

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(addStub.args.map(([modules]) => modules)).to.deep.equal([
      ["pkg:modA@1.0.0"],
    ]);
  });
});
