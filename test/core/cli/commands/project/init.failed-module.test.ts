import { expect } from "chai";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  commandsModuleInitActionModule as moduleInitModule,
  commandsProjectInitCommand as cmdInit,
} from "../../../../../src/cli";
import { FAILURE_EXIT_CODE } from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
import { fakePrompts } from "../../../../helpers/fake-prompts";
import {
  cleanupTempDir,
  listDirectory,
  makeTempDir,
} from "../../../../helpers/temp";

const IMPORT_MISSING_MODULE = ["my-project", true, "local", "../missing"];

describe("project init when the first module cannot be added", () => {
  let root: string;
  let projectDir: string;
  let feedback: () => string;

  beforeEach(() => {
    root = makeTempDir("ajs-init-failed-");
    projectDir = path.join(root, "my-project");
    feedback = collectStderr();
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(root);
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("removes the directory it created for an imported module", async () => {
    fakePrompts({ answers: IMPORT_MISSING_MODULE });

    await cmdInit().parseAsync(["node", "test", projectDir]);

    expect(existsSync(projectDir)).to.equal(false);
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
    expect(feedback()).to.not.include("Created project");
  });

  it("removes only what the import wrote in a directory that existed", async () => {
    mkdirSync(path.join(projectDir, "antelope-lock"), { recursive: true });
    writeFileSync(path.join(projectDir, "notes.md"), "mine");
    fakePrompts({ answers: IMPORT_MISSING_MODULE });

    await cmdInit().parseAsync(["node", "test", projectDir]);

    expect(listDirectory(projectDir)).to.have.members([
      "antelope-lock",
      "notes.md",
    ]);
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });

  it("keeps the module created from a template and names the command that adds it", async () => {
    sinon.stub(moduleInitModule, "moduleInitCommand").resolves();
    fakePrompts({ isInteractive: false });

    await cmdInit().parseAsync(["node", "test", projectDir, "--yes"]);

    expect(feedback())
      .to.include("project modules add . --mode local")
      .and.not.include("Created project");
    expect(listDirectory(projectDir)).to.include("antelope.config.ts");
    expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
  });
});
