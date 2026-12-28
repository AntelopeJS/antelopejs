import type {
  AntelopeConfig,
  ModuleSource,
  ModuleSourceGit,
  ModuleSourceLocalFolder,
} from "@antelopejs/interface-core/config";
import { expect } from "chai";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
  commandsProjectModulesAddActionModule as projectModulesAddModule,
} from "../../../../../../src/cli";
import { DownloaderRegistry } from "../../../../../../src/core/downloaders";
import {
  ModuleCache,
  ModuleManifest,
} from "../../../../../../src/core/modules";
import { cliUiModule as cliUi } from "../../../../../../src/core/output";
import { fakePrompts } from "../../../../../helpers/fake-prompts";
import {
  cleanupTempDir,
  makeTempDir,
  writeJson,
} from "../../../../../helpers/temp";
import {
  interfaceInfo,
  moduleManifest,
  stubLoadedConfig,
} from "../../../fixtures";
import {
  ADDED_MOD_A,
  installFixture,
  MOD_A,
  stubTaskOutput,
} from "./install-fixtures";

describe("project modules install behavior: analyzes dependencies and installs selected modules", () => {
  const fixture = installFixture();

  it("analyzes dependencies and installs selected modules", async () => {
    const baseConfig: AntelopeConfig = {
      name: "proj",
      modules: {
        app: { source: { type: "package", package: "app", version: "1.0.0" } },
      },
    };

    sinon.stub(common, "readConfig").resolves(baseConfig);
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon.stub(common, "displayNonDefaultGitWarning").returns();
    sinon.stub(gitOps, "loadManifestFromGit").resolves({
      interfaces: {
        [fixture.ifaceName]: "test-iface",
        [fixture.ifaceName2]: "test-iface2",
      },
      starredInterfaces: [],
      templates: [],
    });

    stubLoadedConfig({
      modules: {
        app: { source: { type: "package", package: "app", version: "1.0.0" } },
      },
    });

    sinon.stub(ModuleCache.prototype, "load").resolves();

    const fakeManifest = moduleManifest({
      manifest: { dependencies: { [fixture.ifaceName]: "^1.0.0" } },
      implements: [],
      folder: fixture.tempModuleDir,
    });
    sinon.stub(DownloaderRegistry.prototype, "load").resolves([fakeManifest]);
    sinon
      .stub(DownloaderRegistry.prototype, "getLoaderIdentifier")
      .returns("pkg:module");

    sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));

    sinon.stub(gitOps, "loadInterfacesFromGit").resolves({
      "test-iface": interfaceInfo("@antelopejs/interface-core", {
        description: "core interface",
        modules: [MOD_A],
      }),
    });

    const addStub = sinon
      .stub(projectModulesAddModule, "addModules")
      .resolves(ADDED_MOD_A);

    fakePrompts();

    stubTaskOutput();

    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "success");
    sinon.stub(cliUi, "warning");
    sinon.stub(cliUi, "error");

    const cmd = cmdInstall();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(addStub.called).to.equal(true);
    expect(addStub.firstCall.args[0]).to.deep.equal(["pkg:module@1.0.0"]);
  });
});

function git(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  execFileSync("git", [...identity, ...args], { cwd, stdio: "ignore" });
}

/**
 * The URL of a repository whose `v2` branch only holds a module that
 * implements `ifaceName`. A `~`, as in the short name of a Windows temporary
 * folder, stays as it is, since a git source refuses its encoded form.
 */
function writeProviderRepository(folder: string, ifaceName: string): string {
  mkdirSync(folder);
  git(folder, "init", "--initial-branch=main");
  git(folder, "commit", "--allow-empty", "--no-gpg-sign", "--message", "main");
  git(folder, "checkout", "-b", "v2");
  writeJson(path.join(folder, "package.json"), {
    name: "provider",
    version: "2.0.0",
    antelopeJs: { implements: [ifaceName] },
  });
  git(folder, "add", "--all");
  git(folder, "commit", "--no-gpg-sign", "--message", "v2");
  git(folder, "checkout", "main");
  return decodeURI(pathToFileURL(folder).href);
}

describe("project modules install behavior: writes the source of the interface repository", () => {
  const fixture = installFixture();
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = makeTempDir("ajs-install-source-");
    project = path.join(root, "project");
    const app = path.join(project, "app");
    writeJson(path.join(app, "package.json"), {
      name: "app",
      version: "1.0.0",
      dependencies: { [fixture.ifaceName]: "^1.0.0" },
    });
    symlinkSync(
      path.join(fixture.tempModuleDir, "node_modules"),
      path.join(app, "node_modules"),
      "dir",
    );
    await common.writeConfig(project, {
      name: "proj",
      modules: { app: { source: { type: "local", path: "./app" } } },
    });
  });

  afterEach(() => {
    cleanupTempDir(root);
  });

  async function installWithProvider(source: ModuleSource) {
    sinon
      .stub(gitOps, "loadManifestFromGit")
      .resolves({ interfaces: { [fixture.ifaceName]: "test-iface" } });
    sinon.stub(gitOps, "loadInterfacesFromGit").resolves({
      "test-iface": interfaceInfo(fixture.ifaceName, {
        modules: [{ name: "provider", source: { ...source, id: undefined } }],
      }),
    });
    const output = stubTaskOutput();

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      project,
      "--git",
      common.DEFAULT_GIT_REPO,
    ]);

    const written = await common.readConfig(project);
    return {
      modules: written?.modules,
      headline: output.summary.firstCall.args[0].headline,
    };
  }

  it("keeps the branch and the install command of a git source", async () => {
    const source = {
      type: "git",
      remote: writeProviderRepository(
        path.join(root, "provider"),
        fixture.ifaceName,
      ),
      branch: "v2",
      installCommand: "node --version",
    } satisfies ModuleSourceGit;

    const { modules } = await installWithProvider(source);

    expect(modules?.provider).to.deep.equal({ source });
  });

  it("adds the modules of a local-folder source", async () => {
    const folder = path.join(root, "providers");
    writeJson(path.join(folder, "provider", "package.json"), {
      name: "provider",
      version: "1.0.0",
      antelopeJs: { implements: [fixture.ifaceName] },
    });
    const source = {
      type: "local-folder",
      path: folder,
      installCommand: [],
    } satisfies ModuleSourceLocalFolder;

    const { modules, headline } = await installWithProvider(source);

    expect(headline).to.equal("1 module added to antelope.config.ts");
    expect(modules?.[`:${folder}`]).to.have.deep.nested.property(
      "source.path",
      folder,
    );
  });

  it("warns and counts the import as unresolved when the source does not name its package", async () => {
    const warning = sinon.stub(cliUi, "warning");
    const source: ModuleSource & { version: string } = {
      type: "package",
      version: "1.0.0",
    };

    const { headline } = await installWithProvider(source);

    expect(headline).to.equal(
      "0 modules added to antelope.config.ts, 1 import still unresolved",
    );
    expect(warning.lastCall.args[0])
      .to.include(`${fixture.ifaceName}@^1.0.0 (required by app)`)
      .and.include("provider, its package source is incomplete");
  });
});
