import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import { readText } from "../../../../helpers/temp";
import {
  buildRegistry,
  TEMPLATE_NAME,
  useInitSandbox,
} from "../../../../helpers/template-registry";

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

  const sandbox = useInitSandbox("antelopejs-init-template-dms-");
  let savedPath: string | undefined;

  beforeEach(() => {
    savedPath = process.env.PATH;
    process.env.PATH = [LOCAL_BIN, savedPath].join(path.delimiter);
  });

  afterEach(() => {
    process.env.PATH = savedPath;
  });

  it("starts the project with a ci.yml that has no Renovate sync or module-locks job, and no renovate.json", async () => {
    await cmdInit().parseAsync([
      "node",
      "test",
      sandbox.projectDir,
      "--git",
      buildRegistry(
        sandbox.root,
        { packageManager: "npm" },
        templateDmsFiles(),
      ),
      "--template",
      TEMPLATE_NAME,
      "--git-init",
      "--yes",
    ]);

    const ci = readText(
      path.join(sandbox.projectDir, ".github", "workflows", "ci.yml"),
    );
    expect(ci).to.match(/^ {2}ci:$/m);
    expect(ci).to.not.match(/^ {2}(?:renovate-sync|module-locks):/m);
    expect(existsSync(path.join(sandbox.projectDir, "renovate.json"))).to.equal(
      false,
    );
  });
});
