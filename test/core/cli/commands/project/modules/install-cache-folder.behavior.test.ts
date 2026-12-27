import { expect } from "chai";
import { mkdirSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commandsProjectModulesLocksModule as moduleLocks,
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
import { stubInterfaceCheck } from "../../../fixtures";
import { RELOCK_AUTH_JWT } from "./install-fixtures";

describe("project modules install behavior: uses the configured cache folder", () => {
  let root: string;

  beforeEach(() => {
    root = makeTempDir("ajs-install-cache-");
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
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
      .stub(gitOps, "loadManifestFromGit")
      .resolves({ interfaces: {}, starredInterfaces: [], templates: [] });
    const stderr = collectStderr();

    await cmdInstall().parseAsync(["node", "test", "--project", project]);

    expect(stderr()).to.contain("All interfaces are implemented");
    expect(listDirectory(root)).to.have.members(["project", "shared-cache"]);
    expect(listDirectory(project)).to.deep.equal(["antelope.config.ts"]);
  });

  it("creates the cache of each environment in its own cacheFolder", async () => {
    await writeConfig(root, {
      name: "proj",
      cacheFolder: "base-cache",
      environments: { production: { cacheFolder: "production-cache" } },
    });
    sinon.stub(gitOps, "loadManifestFromGit").resolves({ interfaces: {} });
    collectStderr();

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      root,
      "--env",
      "production",
    ]);

    expect(listDirectory(root)).to.have.members([
      "antelope.config.ts",
      "production-cache",
    ]);
  });

  it("with --fix resolves a module again in the cache of every environment", async () => {
    await writeConfig(root, {
      name: "proj",
      cacheFolder: "base-cache",
      environments: {
        staging: {},
        production: { cacheFolder: "production-cache" },
      },
    });
    sinon.stub(gitOps, "loadManifestFromGit").resolves({ interfaces: {} });
    stubInterfaceCheck()
      .onFirstCall()
      .resolves({ unresolved: [], conflicts: [], bumps: [RELOCK_AUTH_JWT] });
    const refresh = sinon.stub(moduleLocks, "refreshModuleLocks").resolves([]);
    collectStderr();

    await cmdInstall().parseAsync(["node", "test", "--project", root, "--fix"]);

    expect(
      refresh.args.map(([, config, modules]) => [config.cacheFolder, modules]),
    ).to.deep.equal([
      ["base-cache", [{ id: "auth-jwt", source: RELOCK_AUTH_JWT.source }]],
      [
        "production-cache",
        [{ id: "auth-jwt", source: RELOCK_AUTH_JWT.source }],
      ],
    ]);
  });
});
