import type {
  AntelopeConfig,
  AntelopeModuleConfig,
} from "@antelopejs/interface-core/config";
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
  getProcessUi,
  stripAnsi,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
  writeJson,
} from "../../../../helpers/temp";
import { moduleManifest, stubLoadedConfig } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

function messageLines(stub: sinon.SinonStub): string[] {
  return stub
    .getCalls()
    .map((call) => stripAnsi(`${call.args[0]} ${call.args[1]}`));
}
describe("project modules behavior: add-cache-and-skips", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("uses the absolute cache folder of the selected environment", async () => {
    const config: AntelopeConfig = {
      name: "proj",
      modules: {},
      cacheFolder: "/tmp/base-cache",
      environments: { production: { cacheFolder: "/tmp/abs-cache" } },
    };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig({ cacheFolder: "/tmp/abs-cache" });
    const loadStub = sinon
      .stub(ModuleCache.prototype, "load")
      .callsFake(function (this: ModuleCache) {
        expect(this.path).to.equal(path.resolve("/tmp/abs-cache"));
        return Promise.resolve();
      });
    sinon.stub(common, "writeConfig").resolves();

    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");
    collectStderr();

    await projectModulesAddCommand([], {
      mode: "package",
      project: "/tmp/project",
      env: "production",
    });
    expect(loadStub.calledOnce).to.equal(true);
  });

  it("skips modules and shows yellow summary when all skipped", async () => {
    const config: AntelopeConfig = { name: "proj", modules: {} };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig({ modules: { existing: {} } });
    sinon.stub(ModuleCache.prototype, "load").resolves();
    sinon.stub(common, "writeConfig").resolves();

    const messageStub = sinon.stub(getProcessUi(), "message");
    const summaryStub = sinon.stub(getProcessUi(), "summary");

    await projectModulesAddCommand(["existing@1.0.0"], {
      mode: "package",
      project: "/tmp/project",
    });

    expect(messageLines(messageStub)).to.deep.equal([
      "skip Skipped existing: already in the project",
    ]);
    expect(summaryStub.firstCall.args[0]).to.deep.include({
      headline: "1 skipped · antelope.config.ts unchanged",
      nextSteps: [],
    });
  });

  it("keeps the entry of a disabled module", async () => {
    const project = makeTempDir("ajs-add-disabled-");
    const billing = {
      source: { type: "local", path: "./billing" },
      disabled: true,
      config: { currency: "EUR" },
    } satisfies AntelopeModuleConfig;
    await common.writeConfig(project, { name: "proj", modules: { billing } });
    const configFile = path.join(project, "antelope.config.ts");
    const configSource = readText(configFile);
    writeJson(path.join(project, "billing", "package.json"), {
      name: "billing",
      version: "1.0.0",
    });
    sinon
      .stub(DownloaderRegistry.prototype, "load")
      .resolves([moduleManifest()]);
    const messageStub = sinon.stub(getProcessUi(), "message");
    sinon.stub(getProcessUi(), "summary");

    try {
      await projectModulesAddCommand(["./billing"], { mode: "local", project });

      expect(readText(configFile)).to.equal(configSource);
      expect(messageLines(messageStub)).to.deep.equal([
        "skip Skipped billing: already in the project, but disabled",
      ]);
    } finally {
      cleanupTempDir(project);
    }
  });
});
