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
  cliUiModule as cliUi,
  commandModule as command,
  getProcessUi,
  stripAnsi,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import {
  cleanupTempDir,
  makeTempDir,
  writeJson,
} from "../../../../helpers/temp";
import { stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

function messageLines(stub: sinon.SinonStub): string[] {
  return stub
    .getCalls()
    .map((call) => stripAnsi(`${call.args[0]} ${call.args[1]}`));
}
describe("project modules behavior: add-download-results", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("logs download success when registry returns no manifests", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon
      .stub(DownloaderRegistry.prototype, "getLoaderIdentifier")
      .returns("pkg");
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([]);
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");

    await projectModulesAddCommand(["pkg@1.0.0"], {
      mode: "package",
      project: "/tmp/project",
    });
    expect(messageLines(messageStub)).to.deep.equal([
      "success Added pkg 1.0.0",
    ]);
  });

  it("errors and skips module when download fails with non-error", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig();
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon
      .stub(DownloaderRegistry.prototype, "getLoaderIdentifier")
      .returns("pkg");
    sinon
      .stub(DownloaderRegistry.prototype, "load")
      .callsFake(() => Promise.reject("boom"));
    sinon.stub(common, "writeConfig").resolves();

    const errorStub = sinon.stub(getProcessUi(), "problem");
    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    collectStderr();

    await projectModulesAddCommand(["pkg@1.0.0"], {
      mode: "package",
      project: "/tmp/project",
    });
    expect(errorStub.called).to.equal(true);
    const errorMsg = errorStub.firstCall.args[0].title;
    expect(errorMsg).to.include("boom");
    expect(config.modules).to.not.have.property("pkg");
    expect(process.exitCode).to.equal(1);
  });
});

describe("project modules behavior: the config that add writes for a folder of modules", () => {
  let project: string;

  beforeEach(async () => {
    project = makeTempDir("ajs-add-folder-");
    await common.writeConfig(project, { name: "proj", modules: {} });
    sinon.stub(getProcessUi(), "summary");
    sinon
      .stub(command, "ExecuteCMD")
      .resolves({ code: 0, stdout: "", stderr: "" });
  });
  afterEach(() => {
    sinon.restore();
    cleanupTempDir(project);
  });

  async function addFolder(
    defaults: Record<string, Record<string, string | number>>,
  ) {
    const folder = path.join(project, "modules");
    for (const [name, defaultConfig] of Object.entries(defaults)) {
      writeJson(path.join(folder, name, "package.json"), {
        name,
        version: "1.0.0",
        antelopeJs: { defaultConfig },
      });
    }
    const message = sinon.stub(getProcessUi(), "message");
    await projectModulesAddCommand(["modules"], { mode: "dir", project });
    const written = await common.readConfig(project);
    return {
      entry: written?.modules?.[`:${folder}`],
      messages: messageLines(message).join("\n"),
    };
  }

  it("writes the default configuration of its only module", async () => {
    const { entry } = await addFolder({ a: { port: 1 } });

    expect(entry).to.have.deep.property("config", { port: 1 });
  });

  it("writes none when several modules would share it, and names those that have one", async () => {
    const { entry, messages } = await addFolder({
      a: { port: 1 },
      b: { url: "b" },
    });

    expect(entry).to.have.property("source").and.not.equal(undefined);
    expect(entry).to.not.have.property("config");
    expect(messages).to.include(
      "The default configuration of a, b was not written",
    );
  });
});
