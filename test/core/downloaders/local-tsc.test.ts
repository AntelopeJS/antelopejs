import { expect } from "chai";
import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";

import {
  runInstallCommands,
  type CommandRunner,
} from "../../../src/core/downloaders";
import { ExecuteCMD } from "../../../src/core/output";
import { captureCliError } from "../../helpers/cli-error";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

const silentLogger = { Debug: () => {} };
const EXECUTABLE_MODE = 0o755;
const NPX_TIMEOUT_MS = 60_000;

/** Installs a `tsc` in `folder` that leaves an empty file named `ran` next to its `.bin` folder. */
function installTsc(folder: string): void {
  const bin = path.join(folder, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "tsc"), '#!/bin/sh\n: > "$(dirname "$0")/ran"', {
    mode: EXECUTABLE_MODE,
  });
  writeFileSync(
    path.join(bin, "tsc.cmd"),
    '@call :mark\r\n@exit /b 0\r\n:mark\r\n@type nul > "%~dp0ran"\r\n',
  );
}

/** The variables of this process without its npm settings, and with an `npx` first on the path that always fails. */
function envWithBrokenNpx(folder: string): NodeJS.ProcessEnv {
  mkdirSync(folder);
  writeFileSync(path.join(folder, "npx"), "#!/bin/sh\nexit 1\n", {
    mode: EXECUTABLE_MODE,
  });
  writeFileSync(path.join(folder, "npx.cmd"), "@exit /b 1\r\n");
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() === "PATH") {
      env[name] = `${folder}${path.delimiter}${value}`;
    } else if (!/^npm_config_/i.test(name)) {
      env[name] = value;
    }
  }
  return env;
}

function ranFile(folder: string): string {
  return path.join(folder, "node_modules", ".bin", "ran");
}

function ranTsc(folder: string): boolean {
  return existsSync(ranFile(folder));
}

describe("install command `npx tsc`", () => {
  let root: string;
  let folder: string;

  beforeEach(() => {
    root = makeTempDir("antelopejs-local-tsc-");
    folder = path.join(root, "modules", "app");
    mkdirSync(folder, { recursive: true });
    const env = envWithBrokenNpx(path.join(root, "bin"));
    sinon.stub(process, "env").value(env);
    sinon.stub(os, "homedir").returns(path.join(root, "home"));
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(root);
  });

  async function commandRunFor(command: string): Promise<string> {
    const exec = sinon
      .stub<Parameters<CommandRunner>, ReturnType<CommandRunner>>()
      .resolves({ stdout: "", stderr: "", code: 0 });
    await runInstallCommands(exec, silentLogger, "app", folder, command);
    return exec.firstCall.args[0];
  }

  it("runs the tsc of the module folder, not the one of a parent, without npx", async () => {
    installTsc(root);
    installTsc(folder);

    await runInstallCommands(
      ExecuteCMD,
      silentLogger,
      "app",
      folder,
      "npx tsc",
    );

    expect([ranTsc(folder), ranTsc(root)]).to.deep.equal([true, false]);
  });

  it("runs the tsc that npx picks for a linked module, above the link or above its real folder as the system decides, without npx", async function () {
    this.timeout(NPX_TIMEOUT_MS);
    installTsc(root);
    const project = path.join(root, "other", "project");
    installTsc(project);
    const link = path.join(project, "app");
    symlinkSync(folder, link, "junction");

    await runInstallCommands(ExecuteCMD, silentLogger, "app", link, "npx tsc");
    const direct = [root, project].map(ranTsc);
    rmSync(ranFile(root), { force: true });
    rmSync(ranFile(project), { force: true });
    rmSync(path.join(root, "bin"), { recursive: true });
    await ExecuteCMD("npx tsc", { cwd: link });
    const npx = [root, project].map(ranTsc);

    expect(npx).to.have.members([true, false]);
    expect(direct).to.deep.equal(npx);
  });

  it("starts npx when no tsc is installed, or for a command other than `npx tsc`", async () => {
    const missing = await commandRunFor("npx tsc");
    installTsc(folder);

    expect([missing, await commandRunFor("npx tsc -p src")]).to.deep.equal([
      "npx tsc",
      "npx tsc -p src",
    ]);
  });

  it("starts npx when npm is configured with node-options, which only npm passes on", async () => {
    installTsc(folder);
    const setting = "node-options=--max-old-space-size=8192\n";
    const commands: string[] = [];
    for (const file of [
      path.join(root, ".npmrc"),
      path.join(root, "home", ".npmrc"),
    ]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, setting);
      commands.push(await commandRunFor("npx tsc"));
      rmSync(file);
    }
    process.env.NPM_CONFIG_NODE_OPTIONS = "--max-old-space-size=8192";
    commands.push(await commandRunFor("npx tsc"));

    expect(commands).to.deep.equal(["npx tsc", "npx tsc", "npx tsc"]);
  });

  it("names the configured command when the local tsc fails", async () => {
    installTsc(folder);
    const bin = path.join(folder, "node_modules", ".bin");
    writeFileSync(path.join(bin, "tsc"), "#!/bin/sh\nexit 2\n");
    writeFileSync(path.join(bin, "tsc.cmd"), "@exit /b 2\r\n");

    const failure = await captureCliError(() =>
      runInstallCommands(ExecuteCMD, silentLogger, "app", folder, "npx tsc"),
    );

    expect(failure.problem.reason).to.equal("'npx tsc' exited with code 2.");
  });
});
