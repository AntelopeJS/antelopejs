import { expect } from "chai";
import sinon from "sinon";

import {
  commandsProjectModulesLocksModule as moduleLocks,
  commandsProjectModulesUpdateCommand as cmdUpdate,
  commonModule as common,
} from "../../../../../src/cli";
import {
  cliUiModule as cliUi,
  commandModule as command,
  getProcessUi,
} from "../../../../../src/core/output";
import {
  expectProjectNotFound,
  expectUnknownEnvironment,
} from "../../../../helpers/cli-error";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";
import { stubInterfaceCheck, stubLoadedConfig } from "../../fixtures";
describe("project modules behavior: update-config", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("errors when project config is missing for update", async () => {
    sinon.stub(common, "readConfig").resolves(undefined);
    sinon.stub(cliUi, "info");

    await expectProjectNotFound(() =>
      cmdUpdate().parseAsync(["node", "test", "--project", "/tmp/project"]),
    );
  });

  it("errors when environment is missing for update", async () => {
    sinon
      .stub(common, "readConfig")
      .resolves({ name: "proj", environments: {} });
    const infoStub = sinon.stub(cliUi, "info");

    await expectUnknownEnvironment(
      () =>
        cmdUpdate().parseAsync([
          "node",
          "test",
          "--project",
          "/tmp/project",
          "--env",
          "staging",
        ]),
      "staging",
    );

    expect(infoStub.called).to.equal(false);
  });

  it("errors when no modules are installed for update", async () => {
    sinon.stub(common, "readConfig").resolves({ name: "proj", modules: {} });
    stubLoadedConfig();
    const errorStub = sinon.stub(cliUi, "error");
    sinon.stub(cliUi, "info");

    const cmd = cmdUpdate();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(errorStub.called).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });
});

describe("project modules behavior: update of a module that envOverrides changes", () => {
  let project: string;

  beforeEach(() => {
    project = makeTempDir("ajs-update-overrides-");
    stubInterfaceCheck();
    sinon.stub(moduleLocks, "refreshModuleLocks").resolves([]);
    sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");
  });
  afterEach(() => {
    sinon.restore();
    cleanupTempDir(project);
  });

  it("writes neither the package name nor the version the variables give", async () => {
    await common.writeConfig(project, {
      name: "proj",
      modules: {
        foo: { source: { type: "package", package: "foo", version: "^1.0.0" } },
        bar: ">=1.0.0 <3.0.0",
      },
      envOverrides: {
        FOO_PACKAGE: "modules.foo.source.package",
        BAR_VERSION: "modules.bar.version",
      },
    });
    sinon.stub(process, "env").value({
      ...process.env,
      FOO_PACKAGE: "@mirror/foo",
      BAR_VERSION: "1.0.0",
    });
    const lookup = sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: "2.0.0", stderr: "" });

    await cmdUpdate().parseAsync(["node", "test", "--project", project]);

    expect(lookup.firstCall.args[1]).to.include("@mirror/foo");
    expect((await common.readConfig(project))?.modules).to.deep.equal({
      foo: { source: { type: "package", package: "foo", version: "^2.0.0" } },
      bar: ">=1.0.0 <3.0.0",
    });
  });
});
