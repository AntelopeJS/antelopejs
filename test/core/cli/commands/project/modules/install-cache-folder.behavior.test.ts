import { expect } from "chai";
import { mkdirSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
  writeConfig,
} from "../../../../../../src/cli";
import { collectStderr } from "../../../../../helpers/capture-output";
import {
  cleanupTempDir,
  listDirectory,
  makeTempDir,
} from "../../../../../helpers/temp";

describe("project modules install behavior: uses absolute cache folder when configured", () => {
  let root: string;

  beforeEach(() => {
    root = makeTempDir("ajs-install-cache-");
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(root);
  });

  it("creates the module cache in an absolute cacheFolder, not in the project", async () => {
    const project = path.join(root, "project");
    mkdirSync(project);
    await writeConfig(project, {
      name: "proj",
      cacheFolder: path.join(root, "shared-cache"),
      modules: {},
    });
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon
      .stub(gitOps, "loadManifestFromGit")
      .resolves({ interfaces: {}, starredInterfaces: [], templates: [] });
    const stderr = collectStderr();

    await cmdInstall().parseAsync(["node", "test", "--project", project]);

    expect(stderr()).to.contain("All interfaces are implemented");
    expect(listDirectory(root)).to.have.members(["project", "shared-cache"]);
    expect(listDirectory(project)).to.deep.equal(["antelope.config.ts"]);
  });
});
