import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import {
  commandModule as command,
  cliUiModule as cliUi,
} from "../../../../../src/core/output";
import {
  buildRegistry,
  isolateHome,
  TEMPLATE_NAME,
} from "../../../../helpers/template-registry";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

const SYNC = "npm run sync";

/** A template whose package.json has `sync` as its sync script. */
function templateFiles(sync: string) {
  return {
    "package.json": JSON.stringify({ name: "custom-tpl", scripts: { sync } }),
  };
}

describe("project init for a template that syncs its guardrails", function () {
  this.timeout(60_000);

  let root: string;
  let projectDir: string;
  let restoreEnvironment: () => void;
  let executed: string[];
  let repositoryAtSync: boolean[];

  async function initWith(sync: string, gitInit: string): Promise<void> {
    await cmdInit().parseAsync([
      "node",
      "test",
      projectDir,
      "--git",
      buildRegistry(root, { packageManager: "npm" }, templateFiles(sync)),
      "--template",
      TEMPLATE_NAME,
      gitInit,
      "--yes",
    ]);
  }

  beforeEach(() => {
    root = makeTempDir("antelopejs-init-sync-");
    projectDir = path.join(root, "project");
    restoreEnvironment = isolateHome(root);
    executed = [];
    repositoryAtSync = [];
    const run = command.ExecuteCMD;
    sinon.stub(command, "ExecuteCMD").callsFake((line, options) => {
      executed.push(line);
      if (line === SYNC) {
        repositoryAtSync.push(existsSync(path.join(projectDir, ".git")));
      }
      return line === SYNC
        ? Promise.resolve({ stdout: "", stderr: "", code: 0 })
        : run(line, options);
    });
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi.Spinner.prototype, "fail").resolves();
    sinon.stub(cliUi.Spinner.prototype, "update").resolves();
    sinon.stub(console, "log");
  });

  afterEach(() => {
    sinon.restore();
    restoreEnvironment();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(root);
  });

  it("runs the project's sync once its repository exists, when the sync runs antelopejs-sync", async () => {
    await initWith("antelopejs-sync --profile template", "--git-init");

    expect(executed).to.include(SYNC);
    expect(repositoryAtSync).to.deep.equal([true]);
  });

  it("runs no sync without a git repository, which antelopejs-sync needs", async () => {
    await initWith("antelopejs-sync", "--no-git-init");

    expect(executed).to.not.include(SYNC);
  });

  it("runs no sync script that does something else", async () => {
    await initWith("node scripts/sync-database.js", "--git-init");

    expect(executed).to.not.include(SYNC);
  });
});
