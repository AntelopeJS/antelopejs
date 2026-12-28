import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesLocksModule as moduleLocks,
  commonModule as common,
  projectModulesRemoveCommand,
} from "../../../../../src/cli";
import {
  cliUiModule as cliUi,
  FAILURE_EXIT_CODE,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
describe("project modules behavior: remove-missing", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("errors when none of the specified modules are installed", async () => {
    sinon
      .stub(common, "readConfig")
      .resolves({ name: "proj", modules: { foo: {} } });
    stubLoadedConfig({ modules: { foo: {} } });
    const errorStub = sinon.stub(cliUi, "error");
    sinon.stub(cliUi, "info");

    await projectModulesRemoveCommand(["bar"], {
      project: "/tmp/project",
      force: false,
    });

    expect(errorStub.called).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it("answers a name that only exists on Object.prototype as not installed", async () => {
    sinon
      .stub(common, "readConfig")
      .resolves({ name: "proj", modules: { foo: {} } });
    stubLoadedConfig({ modules: { foo: {} } });
    const errorStub = sinon.stub(cliUi, "error");
    sinon.stub(cliUi, "info");
    const writeStub = sinon.stub(common, "writeConfig").resolves();

    await projectModulesRemoveCommand(["constructor"], {
      project: "/work/project",
      force: false,
    });

    expect(errorStub.firstCall.args[0]).to.equal(
      "None of the specified modules are installed in this project.",
    );
    expect(writeStub.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it("errors when some modules are missing without force", async () => {
    const config: AntelopeConfig = {
      name: "proj",
      modules: {
        foo: { source: { type: "package", package: "foo", version: "1.0.0" } },
        bar: { source: { type: "package", package: "bar", version: "1.0.0" } },
      },
    };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig({ modules: { foo: {}, bar: {} } });
    const errorStub = sinon.stub(cliUi, "error");
    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "warning");
    const writeStub = sinon.stub(common, "writeConfig").resolves();

    await projectModulesRemoveCommand(["foo", "missing"], {
      project: "/tmp/project",
      force: false,
    });

    expect(errorStub.called).to.equal(true);
    expect(writeStub.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it("says where to remove the modules an environment only inherits", async () => {
    sinon.stub(common, "readConfig").resolves({
      name: "proj",
      modules: { db: "1.0.0" },
      environments: { production: {} },
    });
    stubLoadedConfig({ modules: { db: {} } });
    const writeStub = sinon.stub(common, "writeConfig").resolves();
    const stderr = collectStderr();

    await projectModulesRemoveCommand(["db"], {
      project: "/tmp/project",
      env: "production",
      force: false,
    });

    expect(stderr())
      .to.include("Environment production declares no module of its own")
      .and.include("Its modules come from the base configuration: db");
    expect(writeStub.called).to.equal(false);
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });

  async function removeInProduction(
    modules: string[],
    force: boolean,
  ): Promise<{ text: string; writes: number }> {
    sinon.stub(common, "readConfig").resolves({
      name: "proj",
      modules: { db: "1.0.0" },
      environments: { production: { modules: { web: "1.0.0" } } },
    });
    stubLoadedConfig({ modules: { db: {}, web: {} } });
    const writeStub = sinon.stub(common, "writeConfig").resolves();
    sinon.stub(moduleLocks, "pruneModuleLocks").resolves([]);
    const stderr = collectStderr();
    await projectModulesRemoveCommand(modules, {
      project: "/tmp/project",
      env: "production",
      force,
    });
    return { text: stderr(), writes: writeStub.callCount };
  }

  it("says that the base configuration declares a module the environment does not", async () => {
    const { text, writes } = await removeInProduction(["db"], false);

    expect(text)
      .to.include("Environment production does not declare db")
      .and.include("The base configuration does. Remove them there")
      .and.not.include("None of the specified modules are installed");
    expect(writes).to.equal(0);
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });

  it("with --force skips the module of the base configuration and says where it is", async () => {
    const { text, writes } = await removeInProduction(["web", "db"], true);

    expect(text)
      .to.include("Removed web")
      .and.include("Skipped db: declared in the base configuration");
    expect(writes).to.equal(1);
  });
});
