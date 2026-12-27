import { expect } from "chai";
import type { Command } from "commander";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";

import {
  commandsModuleTestCommand as cmdTest,
  commonModule as common,
  moduleTestCommand,
} from "../../../../../src/cli";
import { CliError, getProcessUi } from "../../../../../src/core/output";
import { testModuleModule } from "../../../../../src/core/test";
import { expectInstanceOf, rejectionOf } from "../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

const MODULE_WITH_TESTS = {
  name: "modA",
  antelopeJs: { test: "antelope.test.ts" },
};

function helpOf(command: Command): string {
  let help = "";
  command.configureOutput({ writeOut: (text) => (help += text) });
  command.outputHelp();
  return help;
}

describe("module test behavior", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("fails once when the module directory does not exist", async () => {
    const testStub = sinon.stub(testModuleModule, "TestModule").resolves(0);
    const missing = path.join(os.tmpdir(), "ajs-missing-module-directory");

    const failure = await rejectionOf(moduleTestCommand(missing, { file: [] }));

    expectInstanceOf(failure, CliError);
    expect(failure.problem.title).to.equal(
      `Directory ${missing} does not exist`,
    );
    expect(testStub.called).to.equal(false);
  });

  it("fails once when the directory holds no module", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ajs-no-module-"));
    sinon.stub(testModuleModule, "TestModule").resolves(0);

    try {
      const failure = await rejectionOf(
        moduleTestCommand(directory, { file: [] }),
      );

      expectInstanceOf(failure, CliError);
      expect(failure.problem).to.include({
        title: `No AntelopeJS module in ${directory}`,
        reason: "The directory has no readable package.json.",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("explains how to add a missing test configuration", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ name: "modA", version: "1.0.0" });
    const testStub = sinon.stub(testModuleModule, "TestModule").resolves(0);

    const failure = await rejectionOf(
      moduleTestCommand("/tmp/module", { file: [] }),
    );

    expectInstanceOf(failure, CliError);
    expect(failure.problem).to.deep.equal({
      title: "Module modA has no test configuration",
      reason:
        "The antelopeJs.test field of its package.json does not name a test configuration file.",
      fixes: [
        'Create antelope.test.ts, exporting defineConfig({ name, modules, test: { folder: "test" } }) from @antelopejs/interface-core/config',
        'Point package.json to it: "antelopeJs": { "test": "antelope.test.ts" }',
        "Docs: https://antelopejs.com/docs/module-development/testing",
      ],
    });
    expect(testStub.called).to.equal(false);
  });

  it("runs TestModule when module is valid", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ version: "1.0.0", ...MODULE_WITH_TESTS });
    sinon.stub(getProcessUi(), "message");

    const testStub = sinon.stub(testModuleModule, "TestModule").resolves(0);

    await moduleTestCommand("/tmp/module", { file: ["/tmp/test.ts"] });

    expect(testStub.calledOnce).to.equal(true);
    expect(testStub.firstCall.args[0]).to.equal(path.resolve("/tmp/module"));
    expect(testStub.firstCall.args[1]).to.deep.equal(["/tmp/test.ts"]);
  });

  it("sets exitCode=1 when TestModule reports failures", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ version: "1.0.0", ...MODULE_WITH_TESTS });
    sinon.stub(getProcessUi(), "message");
    sinon.stub(testModuleModule, "TestModule").resolves(3);

    await moduleTestCommand("/tmp/module", { file: [] });

    expect(process.exitCode).to.equal(1);
  });

  it("leaves exitCode unset when TestModule reports zero failures", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ version: "1.0.0", ...MODULE_WITH_TESTS });
    sinon.stub(getProcessUi(), "message");
    sinon.stub(testModuleModule, "TestModule").resolves(0);

    await moduleTestCommand("/tmp/module", { file: [] });

    expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
  });

  it("parses file options and forwards them", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ version: "1.0.0", ...MODULE_WITH_TESTS });
    sinon.stub(getProcessUi(), "message");

    const testStub = sinon.stub(testModuleModule, "TestModule").resolves(0);

    const cmd = cmdTest();
    await cmd.parseAsync([
      "node",
      "test",
      "/tmp/module",
      "--file",
      "/tmp/a.test.ts",
      "--file",
      "/tmp/b.test.ts",
    ]);

    expect(testStub.calledOnce).to.equal(true);
    expect(testStub.firstCall.args[1]).to.deep.equal([
      path.resolve("/tmp/a.test.ts"),
      path.resolve("/tmp/b.test.ts"),
    ]);
  });
  it("shows an example whose test file is inside the module it names", async () => {
    sinon
      .stub(common, "readModuleManifest")
      .resolves({ version: "1.0.0", ...MODULE_WITH_TESTS });
    sinon.stub(getProcessUi(), "message");
    const testStub = sinon.stub(testModuleModule, "TestModule").resolves(0);
    const example = /ajs module test (.* -f .*)/.exec(helpOf(cmdTest()))?.[1];

    await cmdTest().parseAsync(["node", "test", ...(example ?? "").split(" ")]);

    expect(testStub.firstCall.args.slice(0, 2)).to.deep.equal([
      path.resolve("modules/my-module"),
      [path.resolve("modules/my-module/test/auth.test.ts")],
    ]);
  });
});

describe("module test with a malformed package.json", () => {
  it("names the package.json that is not valid JSON", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ajs-bad-module-"));
    const manifestPath = path.join(directory, "package.json");
    await writeFile(manifestPath, "{ garbage");

    try {
      const failure = await rejectionOf(
        moduleTestCommand(directory, { file: [] }),
      );

      expectInstanceOf(failure, CliError);
      expect(failure.problem.title).to.equal(
        `${manifestPath} is not valid JSON`,
      );
      expect(failure.problem.reason).to.include("JSON");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
