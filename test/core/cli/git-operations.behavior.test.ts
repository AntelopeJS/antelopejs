import { expect } from "chai";
import { renameSync, rmSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sinon from "sinon";

import { gitOperationsModule } from "../../../src/cli";
import {
  commandModule as command,
  remoteFolderName,
} from "../../../src/core/output";
import { captureOutputAsync } from "../../helpers/capture-output";
import { redirectHome } from "../../helpers/home";
import {
  buildRegistry,
  isolateHome,
  rewriteRegistryHistory,
  TEMPLATE_NAME,
} from "../../helpers/template-registry";
import {
  cleanupTempDir,
  listDirectory,
  makeTempDir,
  writeJson,
} from "../../helpers/temp";

{
  let registerGitOperationsBehavior: (this: Mocha.Suite) => void;

  async function loadGitOps() {
    const gitOpsPath = require.resolve("../../../src/cli");
    const lockPath = require.resolve("../../../src/utils");
    delete require.cache[gitOpsPath];
    delete require.cache[lockPath];
    return import("../../../src/cli").then(
      (entry) => entry.gitOperationsModule,
    );
  }

  const checkLoadsManifestAndInterfaceInfo: (this: Mocha.Suite) => void =
    function () {
      it("loads manifest and interface info from git cache", async () => {
        const homeDir = makeTempDir();
        const restoreHome = redirectHome(homeDir);
        try {
          const gitOps = await loadGitOps();
          const gitUrl = "https://example.com/repo.git";
          const folderName = remoteFolderName(gitUrl);
          const repoPath = path.join(
            homeDir,
            ".antelopejs",
            "cache",
            folderName,
          );
          await fsPromises.mkdir(path.join(repoPath, "interfaces", "foo"), {
            recursive: true,
          });
          writeJson(path.join(repoPath, "manifest.json"), {
            interfaces: {},
            starredInterfaces: [],
            templates: [],
          });
          writeJson(path.join(repoPath, "interfaces", "foo", "manifest.json"), {
            description: "foo",
            package: "@antelopejs/foo",
            modules: [],
          });

          sinon
            .stub(command, "ExecuteCMD")
            .resolves({ code: 0, stdout: "", stderr: "" });

          const manifest = await gitOps.loadManifestFromGit(gitUrl);
          expect(manifest.templates).to.be.an("array");

          const info = await gitOps.loadInterfaceFromGit(gitUrl, "foo");
          expect(info?.name).to.equal("foo");

          const infos = await gitOps.loadInterfacesFromGit(gitUrl, [
            "foo",
            "missing",
          ]);
          expect(infos.foo).to.not.equal(undefined);
          expect(infos.missing).to.equal(undefined);
        } finally {
          restoreHome();
          cleanupTempDir(homeDir);
        }
      });

      it("copies template using git commands", async () => {
        const moduleDir = makeTempDir();
        const restoreHome = redirectHome(moduleDir);
        try {
          const gitOps = await loadGitOps();
          const execStub = sinon
            .stub(command, "ExecuteCMD")
            .resolves({ code: 0, stdout: "", stderr: "" });

          await gitOps.copyTemplate(
            {
              name: "tpl",
              description: "tpl",
              repository: "https://example.com/repo.git",
              branch: "main",
            },
            moduleDir,
          );

          expect(execStub.called).to.equal(true);
        } finally {
          restoreHome();
          cleanupTempDir(moduleDir);
        }
      });
    };

  const checkThrowsWhenGitCloneFails: (this: Mocha.Suite) => void =
    function () {
      it("throws when git clone fails during setup", async () => {
        const homeDir = makeTempDir();
        const restoreHome = redirectHome(homeDir);
        try {
          const gitOps = await loadGitOps();
          sinon
            .stub(command, "ExecuteCMD")
            .resolves({ code: 1, stdout: "", stderr: "fail" });

          let caught: unknown;
          try {
            await gitOps.loadManifestFromGit("https://example.com/repo.git");
          } catch (error) {
            caught = error;
          }

          expect(caught).to.be.instanceOf(Error);
        } finally {
          restoreHome();
          cleanupTempDir(homeDir);
        }
      });

      it("throws when sparse-checkout setup fails", async () => {
        const homeDir = makeTempDir();
        const restoreHome = redirectHome(homeDir);
        try {
          const gitOps = await loadGitOps();
          const execStub = sinon.stub(command, "ExecuteCMD");
          execStub.onFirstCall().resolves({ code: 0, stdout: "", stderr: "" });
          execStub
            .onSecondCall()
            .resolves({ code: 1, stdout: "", stderr: "sparse fail" });

          let caught: unknown;
          try {
            await gitOps.loadManifestFromGit("https://example.com/repo.git");
          } catch (error) {
            caught = error;
          }

          expect(caught).to.be.instanceOf(Error);
        } finally {
          restoreHome();
          cleanupTempDir(homeDir);
        }
      });

      it("throws when checkout fails", async () => {
        const homeDir = makeTempDir();
        const restoreHome = redirectHome(homeDir);
        try {
          const gitOps = await loadGitOps();
          const execStub = sinon.stub(command, "ExecuteCMD");
          execStub.onCall(0).resolves({ code: 0, stdout: "", stderr: "" });
          execStub.onCall(1).resolves({ code: 0, stdout: "", stderr: "" });
          execStub
            .onCall(2)
            .resolves({ code: 1, stdout: "", stderr: "checkout" });

          let caught: unknown;
          try {
            await gitOps.loadManifestFromGit("https://example.com/repo.git");
          } catch (error) {
            caught = error;
          }

          expect(caught).to.be.instanceOf(Error);
        } finally {
          restoreHome();
          cleanupTempDir(homeDir);
        }
      });
    };

  registerGitOperationsBehavior = () => {
    afterEach(() => {
      sinon.restore();
    });

    describe("loads manifest and interface info from git cache", function () {
      checkLoadsManifestAndInterfaceInfo.call(this);
    });

    describe("throws when git clone fails during setup", function () {
      checkThrowsWhenGitCloneFails.call(this);
    });
  };

  describe("Git operations behavior", function () {
    registerGitOperationsBehavior.call(this);
  });
}

describe("Cached catalog", function () {
  this.timeout(30_000);

  let root: string;
  let registry: string;
  let url: string;
  let restoreHome: () => void;

  async function projectTemplateNames(): Promise<string[]> {
    const manifest = await gitOperationsModule.loadManifestFromGit(url);
    return (manifest.projectTemplates ?? []).map((template) => template.name);
  }

  function cachedCopy(): string {
    const cache = path.join(root, "home", ".antelopejs", "cache");
    const [folder] = listDirectory(cache);
    return path.join(cache, folder);
  }

  beforeEach(async () => {
    root = makeTempDir();
    restoreHome = isolateHome(root);
    registry = buildRegistry(root);
    url = pathToFileURL(registry).href;
    expect(await projectTemplateNames()).to.deep.equal([TEMPLATE_NAME]);
  });

  afterEach(() => {
    restoreHome();
    cleanupTempDir(root);
  });

  it("follows a catalog whose history was rewritten", async () => {
    rewriteRegistryHistory(registry);

    expect(await projectTemplateNames()).to.deep.equal([]);
  });

  it("downloads a catalog again after an interrupted download", async () => {
    rmSync(path.join(cachedCopy(), ".git", "HEAD"));
    rmSync(path.join(cachedCopy(), "manifest.json"));

    expect(await projectTemplateNames()).to.deep.equal([TEMPLATE_NAME]);
  });

  it("reads the cached copy with a warning when the catalog cannot be reached", async () => {
    renameSync(registry, `${registry}-unreachable`);

    let names: string[] = [];
    const { stderr } = await captureOutputAsync(async () => {
      names = await projectTemplateNames();
    });

    expect(names).to.deep.equal([TEMPLATE_NAME]);
    expect(stderr).to.include(url).and.to.include("may be out of date");
  });
});
