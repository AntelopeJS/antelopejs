import { expect } from "chai";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import {
  CANCELLED_EXIT_CODE,
  commandModule as command,
  getProcessTasks,
  runWithErrorBoundary,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";
import {
  buildRegistry,
  isolateHome,
  TEMPLATE_NAME,
} from "../../../../helpers/template-registry";

const INSTALL_COMMAND = /\bnpm\S* (?:install|ci)\b/;
const INSTALL_STOP_MS = 20;

/** Sends the command its Ctrl+C while the install runs, which stops a little later, as npm does. */
function interruptInstall(projectDir: string): void {
  const run = command.ExecuteCMD;
  const others = process.listeners("SIGINT");
  sinon.stub(command, "ExecuteCMD").callsFake(async (line, options) => {
    if (!INSTALL_COMMAND.test(line)) {
      return run(line, options);
    }
    process
      .listeners("SIGINT")
      .filter((listener) => !others.includes(listener))
      .forEach((listener) => listener("SIGINT"));
    await new Promise((resolve) => setTimeout(resolve, INSTALL_STOP_MS));
    writeFileSync(path.join(projectDir, "npm-debug.log"), "interrupted");
    throw new Error("npm was interrupted");
  });
}

describe("project init interrupted while it installs", () => {
  let root: string;
  let restoreEnvironment: () => void;

  beforeEach(() => {
    root = makeTempDir("ajs-init-interrupted-");
    restoreEnvironment = isolateHome(root);
  });

  afterEach(() => {
    sinon.restore();
    restoreEnvironment();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(root);
  });

  it("removes the directory it created and exits as cancelled", async () => {
    const projectDir = path.join(root, "project");
    const registry = buildRegistry(root);
    const feedback = collectStderr();
    interruptInstall(projectDir);

    await runWithErrorBoundary(async () => {
      await cmdInit().parseAsync([
        "node",
        "test",
        projectDir,
        "--git",
        registry,
        "--template",
        TEMPLATE_NAME,
        "--no-git-init",
        "--yes",
      ]);
    });

    expect(process.exitCode).to.equal(CANCELLED_EXIT_CODE);
    expect(existsSync(projectDir)).to.equal(false);
    expect(getProcessTasks().hasRunningTasks()).to.equal(false);
    expect(feedback())
      .to.include("Cancelled")
      .and.not.include("npm was interrupted");
  });
});
