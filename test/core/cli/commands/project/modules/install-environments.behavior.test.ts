import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
} from "../../../../../../src/cli";
import {
  ModuleCache,
  ModuleManifest,
} from "../../../../../../src/core/modules";
import { cliUiModule as cliUi } from "../../../../../../src/core/output";
import { fakePrompts } from "../../../../../helpers/fake-prompts";
import { loadedConfig, stubLoadedConfig } from "../../../fixtures";
import {
  installFixture,
  MOD_A,
  MOD_B,
  stubTaskOutput,
} from "./install-fixtures";

describe("project modules install behavior: analyzes all environments when none is specified", () => {
  const fixture = installFixture();

  it("analyzes all environments when none is specified", async () => {
    const baseConfig: AntelopeConfig = {
      name: "proj",
      environments: { staging: {}, prod: {} },
      modules: {},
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

    const loadStub = stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));

    stubTaskOutput();

    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");

    const cmd = cmdInstall();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(loadStub.args.map(([, environment]) => environment)).to.deep.equal([
      "default",
      "staging",
      "prod",
    ]);
  });

  it("respects the env option when provided", async () => {
    const baseConfig: AntelopeConfig = {
      name: "proj",
      environments: { staging: {} },
      modules: {},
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

    const loadStub = stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));

    stubTaskOutput();

    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");

    const cmd = cmdInstall();
    await cmd.parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
      "--env",
      "staging",
    ]);

    expect(loadStub.calledOnce).to.equal(true);
    expect(loadStub.firstCall.args[1]).to.equal("staging");
  });
});

describe("project modules install behavior: completes the environments that miss an interface", () => {
  const fixture = installFixture();

  it("does not load the catalog when only the base configuration misses an interface, as it adds no module there", async () => {
    const { catalogLoad, configLoad, output } = fixture.stubUnresolvedImport(
      [MOD_A],
      fixture.ifaceName,
      { [fixture.ifaceName]: "test-iface" },
      [],
      { staging: {} },
    );
    configLoad.withArgs(sinon.match.string, "staging").resolves(loadedConfig());

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(catalogLoad.called).to.equal(false);
    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline:
        "0 modules added to antelope.config.ts, 1 import still unresolved",
    });
  });

  it("adds the module chosen once to every environment that misses the interface", async () => {
    const { addStub, configLoad } = fixture.stubUnresolvedImport(
      [MOD_A, MOD_B],
      fixture.ifaceName,
      { [fixture.ifaceName]: "test-iface" },
      [],
      { staging: {}, prod: {} },
    );
    configLoad.withArgs(sinon.match.string, "default").resolves(loadedConfig());
    const prompts = fakePrompts({ answers: [MOD_B] });

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(prompts.asked).to.have.length(1);
    expect(
      addStub.args.map(([modules, { env }]) => ({ env, modules })),
    ).to.deep.equal([
      { env: "staging", modules: ["pkg:modB@2.0.0"] },
      { env: "prod", modules: ["pkg:modB@2.0.0"] },
    ]);
  });

  it("adds a module that the base configuration misses to it only, as every environment inherits it", async () => {
    const { addStub } = fixture.stubUnresolvedImport(
      [MOD_A],
      fixture.ifaceName,
      { [fixture.ifaceName]: "test-iface" },
      [],
      { staging: {}, prod: {} },
    );

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(
      addStub.args.map(([modules, { env }]) => ({ env, modules })),
    ).to.deep.equal([{ env: "default", modules: ["pkg:modA@1.0.0"] }]);
  });

  it("leaves the base configuration alone when an environment has its own module for the interface", async () => {
    const { addStub, configLoad, output, warningStub } =
      fixture.stubUnresolvedImport(
        [MOD_A],
        fixture.ifaceName,
        { [fixture.ifaceName]: "test-iface" },
        [],
        { staging: {}, prod: {} },
      );
    configLoad.withArgs(sinon.match.string, "prod").resolves(loadedConfig());

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(addStub.args.map(([, { env }]) => env)).to.deep.equal(["staging"]);
    expect(
      warningStub.calledOnceWithExactly(
        sinon.match(
          "missing in default but not in prod, so no module was added to the base configuration. Run 'ajs project modules install --env default' to add one for every environment",
        ),
      ),
    ).to.equal(true);
    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline:
        "1 module added to antelope.config.ts, 1 import still unresolved",
    });
  });
});
