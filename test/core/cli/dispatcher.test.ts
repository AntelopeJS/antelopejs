import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import {
  fullCliModule as fullCLI,
  isProductionStartInvocation,
  runCLI,
} from "../../../src/cli";
import { projectLaunchModule as projectLaunch } from "../../../src/core/repl";
import {
  recordingScript,
  writeNodeExecutable,
} from "../../helpers/node-executable";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";

describe("CLI dispatcher", () => {
  const originalPath = process.env.PATH;
  const originalExitCode = process.exitCode;
  const temporaryDirectories: string[] = [];

  afterEach(() => {
    sinon.restore();
    process.exitCode = originalExitCode;
    process.env.PATH = originalPath;
    temporaryDirectories.splice(0).forEach(cleanupTempDir);
  });

  function createExecutable(name: string): string {
    const directory = makeTempDir();
    temporaryDirectories.push(directory);
    const argumentsFile = path.join(directory, "arguments");
    writeNodeExecutable(
      directory,
      name,
      recordingScript(argumentsFile, ['process.argv.slice(2).join(" ")']),
    );
    process.env.PATH = directory;
    return argumentsFile;
  }

  it("recognizes only the canonical production start invocation", () => {
    expect(isProductionStartInvocation(["project", "start"])).to.equal(true);
    expect(isProductionStartInvocation(["project", "run"])).to.equal(false);
    expect(isProductionStartInvocation(["project", "dev"])).to.equal(false);
    expect(isProductionStartInvocation(["project", "build"])).to.equal(false);
    expect(
      isProductionStartInvocation(["project", "start", "--help"]),
    ).to.equal(false);
    for (const flag of ["-h", "-v", "--version"]) {
      expect(isProductionStartInvocation(["project", "start", flag])).to.equal(
        false,
      );
    }
  });

  it("routes project start directly to the build artifact runtime", async () => {
    const launch = sinon.stub(projectLaunch, "launchFromBuild").resolves();
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();

    await runCLI([
      "project",
      "start",
      "--project",
      "fixture",
      "--env",
      "production",
    ]);

    expect(
      launch.calledOnceWith(path.resolve("fixture"), "production", {
        verbose: undefined,
        refreshConfig: false,
      }),
    ).to.equal(true);
    expect(runFullCLI.called).to.equal(false);
  });

  it("never delegates a command registered on the program", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    createExecutable("ajs-config");

    await runCLI(["config", "show"]);

    expect(runFullCLI.calledOnce).to.equal(true);
  });

  it("never delegates a command alias registered on the program", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    createExecutable("ajs-plugin");

    await runCLI(["plugin", "list"]);

    expect(runFullCLI.calledOnce).to.equal(true);
  });

  it("keeps plugin management commands on the full CLI", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();

    await runCLI(["update"]);
    await runCLI(["update", "dms"]);
    await runCLI(["plugins"]);
    await runCLI(["plugin", "list"]);

    expect(runFullCLI.callCount).to.equal(4);
  });

  it("delegates a plugin named after global options", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    createExecutable("ajs-custom");

    await runCLI(["--no-color", "--verbose", "custom", "run"]);

    expect(runFullCLI.called).to.equal(false);
    expect(process.exitCode).to.equal(0);
  });

  it("shows the help of a plugin with the plugin's own --help", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    sinon.stub(process.stderr, "write").returns(true);
    const argumentsFile = createExecutable("ajs-custom");

    await runCLI(["--no-color", "help", "custom", "run"]);

    expect(runFullCLI.called).to.equal(false);
    expect(readText(argumentsFile).trim()).to.equal("run --help");
  });

  it("keeps the help of core commands on the full CLI", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    createExecutable("ajs-project");

    await runCLI(["help", "project"]);
    await runCLI(["help"]);
    await runCLI(["help", "missing-plugin"]);

    expect(runFullCLI.callCount).to.equal(3);
  });

  it("keeps core commands after global options on the full CLI", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();
    createExecutable("ajs-config");

    await runCLI(["--no-color", "config", "show"]);
    await runCLI(["--verbose", "--no-color"]);
    await runCLI(["--verbose", "project", "dev"]);

    expect(runFullCLI.callCount).to.equal(3);
  });

  it("keeps run, dev, and build on the full CLI workflows", async () => {
    const runFullCLI = sinon.stub(fullCLI, "runCLI").resolves();

    await runCLI(["project", "run"]);
    await runCLI(["project", "dev"]);
    await runCLI(["project", "build"]);

    expect(runFullCLI.callCount).to.equal(3);
  });
});
