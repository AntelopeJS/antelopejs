import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  gitOperationsModule as gitOps,
  readConfig,
  runCLI,
  versionCheckModule as versionCheck,
  writeConfig,
} from "../../../src/cli";
import {
  CANCELLED_EXIT_CODE,
  cliUiModule as cliUi,
  FAILURE_EXIT_CODE,
  runWithErrorBoundary,
  SUCCESS_EXIT_CODE,
  USAGE_EXIT_CODE,
} from "../../../src/core/output";
import * as logging from "../../../src/logging";
import { captureOutputAsync } from "../../helpers/capture-output";
import { CANCEL, fakePrompts } from "../../helpers/fake-prompts";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";
import { UNSET_EXIT_CODE } from "../../helpers/exit-code";

const INSTALLED_MODULE = "billing";

function useExitCodeFixture() {
  const originalArgv = process.argv.slice();
  const state = { projectDir: "" };

  beforeEach(async () => {
    state.projectDir = makeTempDir();
    await writeConfig(state.projectDir, {
      name: "exit-codes",
      modules: {
        [INSTALLED_MODULE]: {
          source: { type: "package", package: "billing", version: "1.0.0" },
        },
      },
    });
    sinon.stub(logging, "setupAntelopeProjectLogging");
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi.Spinner.prototype, "fail").resolves();
    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");
    sinon.stub(console, "log");
    sinon.stub(process.stderr, "write").returns(true);
  });

  afterEach(() => {
    sinon.restore();
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(state.projectDir);
  });

  return state;
}

async function runExitCodeCommand(
  args: string[],
): Promise<number | string | undefined> {
  process.argv = ["node", "ajs", ...args];
  await runWithErrorBoundary(() => runCLI(args));
  return process.exitCode ?? SUCCESS_EXIT_CODE;
}

async function configuredModules(projectDir: string): Promise<string[]> {
  const config = await readConfig(projectDir);
  return Object.keys(config?.modules ?? {});
}

describe("CLI exit code contract: command outcomes", () => {
  const state = useExitCodeFixture();

  it("exits 0 when the command succeeds", async () => {
    const code = await runExitCodeCommand([
      "project",
      "modules",
      "remove",
      INSTALLED_MODULE,
      "--project",
      state.projectDir,
    ]);

    expect(code).to.equal(SUCCESS_EXIT_CODE);
    expect(await configuredModules(state.projectDir)).to.deep.equal([]);
  });

  it("exits 1 when the command fails", async () => {
    const code = await runExitCodeCommand([
      "project",
      "modules",
      "remove",
      "nope",
      "--project",
      state.projectDir,
    ]);

    expect(code).to.equal(FAILURE_EXIT_CODE);
    expect(await configuredModules(state.projectDir)).to.deep.equal([
      INSTALLED_MODULE,
    ]);
  });

  it("exits 0 with any --env when the configuration declares no environments", async () => {
    const code = await runExitCodeCommand([
      "project",
      "modules",
      "remove",
      INSTALLED_MODULE,
      "--project",
      state.projectDir,
      "--env",
      "PRODUCTION",
    ]);

    expect(code).to.equal(SUCCESS_EXIT_CODE);
    expect(await configuredModules(state.projectDir)).to.deep.equal([]);
  });

  it("exits 2 when a required argument is missing", async () => {
    const code = await runExitCodeCommand([
      "project",
      "modules",
      "remove",
      "--project",
      state.projectDir,
    ]);

    expect(code).to.equal(USAGE_EXIT_CODE);
  });

  it("exits 0 when help is requested", async () => {
    const stdoutWrite = sinon.stub(process.stdout, "write").returns(true);

    const code = await runExitCodeCommand([
      "project",
      "modules",
      "--help",
    ]).finally(() => stdoutWrite.restore());

    expect(code).to.equal(SUCCESS_EXIT_CODE);
  });

  it("exits 2 on an unknown subcommand of a command group", async () => {
    const code = await runExitCodeCommand(["project", "bogus"]);

    expect(code).to.equal(USAGE_EXIT_CODE);
  });
});

describe("CLI exit code contract: prompts", () => {
  const state = useExitCodeFixture();

  it("exits 130 and writes nothing when a prompt is cancelled", async () => {
    const consoleError = sinon.stub(console, "error");
    fakePrompts({ answers: [CANCEL] });
    const newProject = path.join(state.projectDir, "new-project");

    const code = await runExitCodeCommand(["project", "init", newProject]);

    expect(code).to.equal(CANCELLED_EXIT_CODE);
    expect(consoleError.calledWith("Cancelled")).to.equal(true);
    expect(existsSync(newProject)).to.equal(false);
  });

  it("exits 2 naming the flags when a prompt cannot be answered", async () => {
    fakePrompts({ isInteractive: false });
    sinon.stub(gitOps, "loadManifestFromGit").resolves({
      templates: [{ name: "basic", repository: "", branch: "" }],
      interfaces: {},
      starredInterfaces: [],
    });
    const newProject = path.join(state.projectDir, "new-project");

    const code = await runExitCodeCommand(["project", "init", newProject]);

    expect(code).to.equal(USAGE_EXIT_CODE);
    expect(existsSync(newProject)).to.equal(false);
  });
});

describe("CLI exit code without arguments", () => {
  const originalArgv = process.argv.slice();

  afterEach(() => {
    sinon.restore();
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("exits 0 and prints the help on stdout", async () => {
    sinon.stub(logging, "setupAntelopeProjectLogging");
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    process.argv = ["node", "ajs"];

    const output = await captureOutputAsync(() =>
      runWithErrorBoundary(() => runCLI([])),
    );

    expect(process.exitCode ?? SUCCESS_EXIT_CODE).to.equal(SUCCESS_EXIT_CODE);
    expect(output.stdout).to.contain("Usage: ajs [options] [command]");
    expect(output.stderr).to.equal("");
  });

  for (const group of [["project"], ["project", "modules"], ["config"]]) {
    it(`exits 0 and prints the help of ajs ${group.join(" ")} on stdout`, async () => {
      sinon.stub(logging, "setupAntelopeProjectLogging");
      sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
      process.argv = ["node", "ajs", ...group];

      const output = await captureOutputAsync(() =>
        runWithErrorBoundary(() => runCLI(group)),
      );

      expect(process.exitCode ?? SUCCESS_EXIT_CODE).to.equal(SUCCESS_EXIT_CODE);
      expect(output.stdout).to.contain(
        `Usage: ajs ${group.join(" ")} [options] [command]`,
      );
      expect(output.stderr).to.equal("");
    });
  }
});
