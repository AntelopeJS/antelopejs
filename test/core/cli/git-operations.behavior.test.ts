import { expect } from "chai";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { gitOperationsModule } from "../../../src/cli";
import { captureOutputAsync } from "../../helpers/capture-output";
import {
  buildRegistry,
  isolateHome,
  rewriteRegistryHistory,
  TEMPLATE_NAME,
} from "../../helpers/template-registry";
import { cleanupTempDir, listDirectory, makeTempDir } from "../../helpers/temp";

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
