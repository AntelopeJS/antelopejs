import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import {
  commonModule as common,
  handlers,
  projectModulesAddCommand,
} from "../../../../../src/cli";
import { DownloaderRegistry } from "../../../../../src/core/downloaders";
import { ModuleCache } from "../../../../../src/core/modules";
import {
  CliError,
  cliUiModule as cliUi,
  commandModule as command,
  FAILURE_EXIT_CODE,
  getProcessUi,
  stripAnsi,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { captureCliError } from "../../../../helpers/cli-error";
import { moduleManifest, stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

function messageLines(stub: sinon.SinonStub): string[] {
  return stub
    .getCalls()
    .map((call) => stripAnsi(`${call.args[0]} ${call.args[1]}`));
}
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
    sinon
      .stub(DownloaderRegistry.prototype, "getLoaderIdentifier")
      .returns("pkg");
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

    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");
    collectStderr();

    await projectModulesAddCommand(["existing", "newmod"], {
      mode: "package",
      project: "/tmp/project",
    });

    expect(writeStub.calledOnce).to.equal(true);
    expect(config.modules).to.have.property("newmod");
  });

  it("reports each added module with its source, then one summary", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    const originalHandler = handlers.get("local");
    handlers.set("local", async () => ["absMod", "local-src"]);
    const absPath = "/tmp/abs-module";

    try {
      await projectModulesAddCommand([absPath], {
        mode: "local",
        project: "/tmp/project",
      });
    } finally {
      if (originalHandler) {
        handlers.set("local", originalHandler);
      }
    }

    expect(messageLines(messageStub)).to.deep.equal([
      "success Added absMod local-src",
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

  it("adds a local module named after an Object.prototype key", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");

    const originalHandler = handlers.get("local");
    handlers.set("local", async () => ["constructor", "local-src"]);

    try {
      await projectModulesAddCommand(["./constructor"], {
        mode: "local",
        project: "/work/project",
      });
    } finally {
      if (originalHandler) {
        handlers.set("local", originalHandler);
      }
    }

    expect(messageLines(messageStub)).to.deep.equal([
      "success Added constructor local-src",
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
