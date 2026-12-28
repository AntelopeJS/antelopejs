import { expect } from "chai";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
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
            .stub(command, "ExecuteFile")
            .resolves({ code: 0, stdout: "", stderr: "" });

          const manifest = await gitOps.loadManifestFromGit(gitUrl);
          expect(manifest.templates).to.be.an("array");

          const infos = await gitOps.loadInterfacesFromGit(gitUrl, [
            "foo",
            "missing",
          ]);
          expect(infos.foo.name).to.equal("foo");
          expect(infos.missing).to.equal(undefined);
        } finally {
          restoreHome();
          cleanupTempDir(homeDir);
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
            .stub(command, "ExecuteFile")
            .resolves({ code: 1, stdout: "", stderr: "fail" });

          let caught: unknown;
          try {
            await gitOps.loadManifestFromGit("https://example.com/repo.git");
          } catch (error) {
            caught = error;
          }

          expect(String(caught)).to.include("Command 'git clone");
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
          const execStub = sinon.stub(command, "ExecuteFile");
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

          expect(String(caught)).to.include("Command 'git sparse-checkout");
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
          const execStub = sinon.stub(command, "ExecuteFile");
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

          expect(String(caught)).to.include("Command 'git checkout");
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

describe("Git operations on a catalog whose values hold shell syntax", () => {
  let root: string;
  let marker: string;
  let restoreHome: () => void;

  const withShellCommand = (value: string) =>
    `${value} & echo probe > ${marker} `;

  beforeEach(() => {
    root = makeTempDir("ajs-catalog-");
    marker = path.join(makeTempDir("ajs-marker-"), "marker");
    restoreHome = isolateHome(root);
  });

  afterEach(() => {
    restoreHome();
    cleanupTempDir(root);
    cleanupTempDir(path.dirname(marker));
  });

  it("runs none of it from an interface folder", async () => {
    const catalog = `file://${buildRegistry(root)}`;

    await gitOperationsModule
      .loadInterfacesFromGit(catalog, [withShellCommand("foo")])
      .catch(() => undefined);
    expect(existsSync(marker)).to.equal(false);
  });

  for (const field of ["branch", "repository"] as const) {
    it(`runs none of it from the ${field} of a template`, async () => {
      buildRegistry(root);
      const template = {
        name: "tpl",
        repository: path.join(root, "template"),
        branch: "main",
      };

      await gitOperationsModule
        .copyTemplate(
          { ...template, [field]: withShellCommand(template[field]) },
          path.join(root, "project"),
        )
        .catch(() => undefined);

      expect(existsSync(marker)).to.equal(false);
    });
  }

  it("runs none of it from the catalog address", async () => {
    const catalog = `file://${buildRegistry(root)}`;

    await gitOperationsModule
      .loadManifestFromGit(withShellCommand(catalog))
      .catch(() => undefined);

    expect(existsSync(marker)).to.equal(false);
  });

  it("reads a catalog and copies a template whose paths hold a space", async () => {
    const spaced = path.join(root, "my catalogs");
    mkdirSync(spaced);
    const catalog = buildRegistry(spaced);
    const project = path.join(root, "project");

    const manifest = await gitOperationsModule.loadManifestFromGit(catalog);
    await gitOperationsModule.copyTemplate(
      {
        name: "tpl",
        repository: path.join(spaced, "template"),
        branch: "main",
      },
      project,
    );

    expect(manifest.projectTemplates).to.have.length(1);
    expect(existsSync(path.join(project, "package.json"))).to.equal(true);
  });
});
