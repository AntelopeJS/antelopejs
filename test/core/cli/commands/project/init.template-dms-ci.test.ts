import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import { cliUiModule as cliUi } from "../../../../../src/core/output";
import {
  buildRegistry,
  isolateHome,
  TEMPLATE_NAME,
} from "../../../../helpers/template-registry";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
} from "../../../../helpers/temp";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

const REPOSITORY_ROOT = path.resolve(__dirname, "../../../../..");
const FIXTURE = path.join(REPOSITORY_ROOT, "test", "fixtures", "template-dms");
const LOCAL_BIN = path.join(REPOSITORY_ROOT, "node_modules", ".bin");

/**
 * The files of AntelopeJS/template-dms that decide a scaffold's CI: its
 * `ci.yml` with the jobs only the template repository can run, its Renovate
 * config, the writing skill folder that marks a template source, and its
 * `sync` script.
 */
function templateDmsFiles() {
  return {
    "package.json": JSON.stringify({
      name: "template-dms",
      scripts: { sync: "antelopejs-sync --profile template" },
    }),
    ".github/workflows/ci.yml": readText(path.join(FIXTURE, "ci.yml")),
    "renovate.json": readText(path.join(FIXTURE, "renovate.json")),
    ".agents/skills/technical-writing/SKILL.md": "# technical-writing\n",
  };
}

describe("project init from template-dms", function () {
  this.timeout(120_000);

  let root: string;
  let projectDir: string;
  let restoreEnvironment: () => void;
  let savedPath: string | undefined;

  beforeEach(() => {
    root = makeTempDir("antelopejs-init-template-dms-");
    projectDir = path.join(root, "project");
    restoreEnvironment = isolateHome(root);
    savedPath = process.env.PATH;
    process.env.PATH = [LOCAL_BIN, savedPath].join(path.delimiter);
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi.Spinner.prototype, "fail").resolves();
    sinon.stub(cliUi.Spinner.prototype, "update").resolves();
    sinon.stub(console, "log");
  });

  afterEach(() => {
    sinon.restore();
    process.env.PATH = savedPath;
    restoreEnvironment();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(root);
  });

  it("starts the project with a ci.yml that has no Renovate sync or module-locks job, and no renovate.json", async () => {
    await cmdInit().parseAsync([
      "node",
      "test",
      projectDir,
      "--git",
      buildRegistry(root, { packageManager: "npm" }, templateDmsFiles()),
      "--template",
      TEMPLATE_NAME,
      "--git-init",
      "--yes",
    ]);

    const ci = readText(
      path.join(projectDir, ".github", "workflows", "ci.yml"),
    );
    expect(ci).to.match(/^ {2}ci:$/m);
    expect(ci).to.not.match(/^ {2}(?:renovate-sync|module-locks):/m);
    expect(existsSync(path.join(projectDir, "renovate.json"))).to.equal(false);
  });
});
