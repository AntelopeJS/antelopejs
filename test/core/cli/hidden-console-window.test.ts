import { expect } from "chai";
import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { nodeGlobalRootResolver, runInheritedProcess } from "../../../src/cli";
import {
  ExecuteCMD,
  ExecuteFile,
  getModuleCacheInstallCommand,
  getPackageManagerWithVersion,
  loadChildProcess,
} from "../../../src/core/output";
import { createSignalTarget } from "../../helpers/cli-plugins";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

type Launcher = "exec" | "execFile" | "execSync" | "spawn" | "spawnSync";

/** Fails unless call one of `stub` received `windowsHide: true` at argument `index`. */
function expectHiddenWindow(stub: sinon.SinonStub, index: number): void {
  expect(stub.calledOnce, "the launcher was not called once").to.equal(true);
  expect(stub.firstCall.args[index]).to.have.property("windowsHide", true);
}

function finishedChild(): childProcess.ChildProcess {
  return new childProcess.ChildProcess();
}

describe("Commands the core starts hide their console window", () => {
  let folder: string | undefined;

  afterEach(() => {
    sinon.restore();
    if (folder) {
      cleanupTempDir(folder);
      folder = undefined;
    }
  });

  function stubLauncher(name: Launcher): sinon.SinonStub {
    return sinon.stub(childProcess, name);
  }

  it("ExecuteCMD hides the window of a shell command", async () => {
    const exec = stubLauncher("exec").callsFake((_command, _options, done) => {
      done(null, "", "");
      return finishedChild();
    });

    await ExecuteCMD("npm view @antelopejs/core version", { cwd: "." });

    expectHiddenWindow(exec, 1);
    expect(exec.firstCall.args[1]).to.have.property("cwd", ".");
  });

  it("ExecuteFile hides the window of an executable", async () => {
    const execFile = stubLauncher("execFile").callsFake(
      (_file, _args, _options, done) => {
        done(null, "", "");
        return finishedChild();
      },
    );

    await ExecuteFile("npm", ["view", "@antelopejs/core", "version"], {});

    expectHiddenWindow(execFile, 2);
  });

  it("the package manager version probe hides its window", () => {
    const execSync = stubLauncher("execSync").returns("9.0.0\n");

    expect(getPackageManagerWithVersion("pnpm")).to.equal("pnpm@9.0.0");
    expectHiddenWindow(execSync, 1);
  });

  it("the corepack probe hides its window", async () => {
    folder = makeTempDir("ajs-hidden-corepack-");
    writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ packageManager: "pnpm@9.0.0" }),
    );
    const execSync = stubLauncher("execSync").returns("0.30.0\n");

    await getModuleCacheInstallCommand(folder);

    expect(execSync.firstCall.args[0]).to.equal("corepack --version");
    expectHiddenWindow(execSync, 1);
  });

  it("the global root lookup hides its window", async () => {
    const spawnSync = stubLauncher("spawnSync").returns({
      pid: 0,
      output: [],
      stdout: "/usr/lib/node_modules\n",
      stderr: "",
      status: 0,
      signal: null,
    });

    await nodeGlobalRootResolver("npm");

    expectHiddenWindow(spawnSync, 2);
  });

  it("a process that inherits the terminal keeps its stdio and hides only a console of its own", async () => {
    const child = finishedChild();
    const spawn = stubLauncher("spawn").returns(child);

    const exitCode = runInheritedProcess("ajs-dms", ["build"], {
      platform: "linux",
      signalTarget: createSignalTarget(),
    });
    child.emit("close", 0, null);

    expect(await exitCode).to.equal(0);
    expect(spawn.firstCall.args[2]).to.deep.equal({
      stdio: "inherit",
      windowsHide: true,
    });
  });

  it("loadChildProcess overrides a caller that asks for a visible window", () => {
    const execSync = stubLauncher("execSync").returns("");

    loadChildProcess().execSync("git init", {
      encoding: "utf8",
      windowsHide: false,
    });

    expectHiddenWindow(execSync, 1);
  });
});
