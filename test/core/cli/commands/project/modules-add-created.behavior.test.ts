import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import {
  commonModule as common,
  projectModulesAddCommand,
} from "../../../../../src/cli";
import { DownloaderRegistry } from "../../../../../src/core/downloaders";
import { ModuleCache } from "../../../../../src/core/modules";
import {
  CliError,
  commandModule as command,
  FAILURE_EXIT_CODE,
  getProcessUi,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { captureCliError } from "../../../../helpers/cli-error";
import { messageLines, moduleManifest, stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

describe("project modules behavior: add-created", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("adds modules and skips existing ones", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    const writeStub = sinon.stub(common, "writeConfig").resolves();

    stubLoadedConfig({
      modules: {
        existing: {
          source: { type: "package", package: "existing", version: "1.0.0" },
        },
      },
    });

    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([
      moduleManifest({
        manifest: {
          name: "newmod",
          version: "1.0.0",
          antelopeJs: { defaultConfig: { foo: "bar" } },
        },
      }),
    ]);

    sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: "1.0.0", stderr: "" });
    collectStderr();

    await projectModulesAddCommand(["existing", "newmod"], {
      mode: "package",
      project: "/tmp/project",
    });

    expect(writeStub.calledOnce).to.equal(true);
    expect(config.modules).to.have.nested.property("newmod.config.foo", "bar");
  });

  it("reports each added module with its source, then one summary", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([]);
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    await projectModulesAddCommand(["pkg@1.0.0"], {
      mode: "package",
      project: "/tmp/project",
    });

    expect(messageLines(messageStub)).to.deep.equal([
      "success Added pkg 1.0.0",
    ]);
    expect(summaryStub.calledOnce).to.equal(true);
    expect(summaryStub.firstCall.args[0]).to.deep.include({
      headline: "1 module added to antelope.config.ts",
      nextSteps: [
        {
          command: `ajs project modules install --project ${path.resolve("/tmp/project")}`,
          description: "resolve the interfaces they need",
        },
      ],
    });
  });

  it("adds a module named after an Object.prototype key", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([]);
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");

    await projectModulesAddCommand(["constructor@1.0.0"], {
      mode: "package",
      project: "/work/project",
    });

    expect(messageLines(messageStub)).to.deep.equal([
      "success Added constructor 1.0.0",
    ]);
  });
});

describe("project modules behavior: add two modules of one name", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("skips a module given twice, and refuses another one of the same name", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon
      .stub(DownloaderRegistry.prototype, "load")
      .resolves([moduleManifest()]);
    sinon.stub(common, "writeConfig").resolves();
    sinon.stub(getProcessUi(), "summary");
    const stderr = collectStderr();

    const result = await projectModulesAddCommand(
      [
        "https://one.example/billing.git",
        "https://one.example/billing.git",
        "https://two.example/billing.git",
      ],
      { mode: "git", project: "/tmp/project" },
    );

    expect(result).to.deep.equal({
      added: ["billing"],
      skipped: ["billing"],
      failed: ["billing"],
    });
    expect(config.modules).to.deep.equal({
      billing: {
        source: { type: "git", remote: "https://one.example/billing.git" },
      },
    });
    expect(stderr())
      .to.include("Skipped billing: given twice")
      .and.include("Could not add https://two.example/billing.git");
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });
});

describe("project modules behavior: add to a configuration that refuses the change", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("does not report the module as added", async () => {
    sinon.stub(common, "readConfig").resolves({ name: "proj", modules: {} });
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon
      .stub(DownloaderRegistry.prototype, "load")
      .resolves([moduleManifest()]);
    const refusal = new CliError({ title: "Cannot update modules.billing" });
    sinon.stub(common, "writeConfig").rejects(refusal);
    const stderr = collectStderr();

    const failure = await captureCliError(() =>
      projectModulesAddCommand(["https://one.example/billing.git"], {
        mode: "git",
        project: "/tmp/project",
      }),
    );

    expect(failure).to.equal(refusal);
    expect(stderr()).to.not.include("Added");
  });
});
