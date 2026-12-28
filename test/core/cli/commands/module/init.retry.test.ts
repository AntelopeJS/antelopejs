import { expect } from "chai";
import sinon from "sinon";

import { moduleInitCommand } from "../../../../../src/cli";
import { fakePrompts } from "../../../../helpers/fake-prompts";
import {
  stubModuleInit,
  type ModuleInitStubs,
} from "../../../../helpers/module-init-stubs";
import {
  cleanupTempDir,
  expectJsonFile,
  makeTempDir,
} from "../../../../helpers/temp";
import { rejectionOf } from "../../fixtures";

describe("module init in an empty directory that exists", () => {
  let moduleDir: string;
  let stubs: ModuleInitStubs;

  beforeEach(() => {
    moduleDir = makeTempDir();
    stubs = stubModuleInit();
    fakePrompts({ isInteractive: false });
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(moduleDir);
  });

  function init() {
    return moduleInitCommand(moduleDir, {
      template: "basic",
      pm: "npm",
      gitInit: false,
      yes: true,
    });
  }

  it("runs again after a failed install", async () => {
    stubs.exec.onFirstCall().rejects(new Error("install failed"));
    const failure = await rejectionOf(init());
    expect(failure.message).to.equal("install failed");

    await init();

    expectJsonFile(`${moduleDir}/package.json`).to.deep.equal({});
  });
});
