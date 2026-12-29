import { expect } from "chai";
import * as fsPromises from "node:fs/promises";
import path from "node:path";
import sinon from "sinon";

import { gitOperationsModule as gitOps } from "../../../src/cli";
import {
  commandModule as command,
  ExecError,
  remoteFolderName,
} from "../../../src/core/output";
import { rejectionOf } from "./fixtures";
import { redirectHome } from "../../helpers/home";
import { cleanupTempDir, makeTempDir, writeJson } from "../../helpers/temp";
import type { JsonValue } from "../../helpers/json";

const GIT_URL = "https://example.com/catalog.git";

describe("catalog manifests read from a git catalog", () => {
  let homeDir: string;
  let restoreHome: () => void;
  let repoPath: string;
  let executeFileStub: sinon.SinonStub;

  beforeEach(async () => {
    homeDir = makeTempDir("ajs-catalog-");
    restoreHome = redirectHome(homeDir);
    repoPath = path.join(
      homeDir,
      ".antelopejs",
      "cache",
      remoteFolderName(GIT_URL),
    );
    await fsPromises.mkdir(path.join(repoPath, "interfaces", "foo"), {
      recursive: true,
    });
    executeFileStub = sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: "", stderr: "" });
  });

  afterEach(() => {
    sinon.restore();
    restoreHome();
    cleanupTempDir(homeDir);
  });

  const writeCatalog = (manifest: JsonValue) =>
    writeJson(path.join(repoPath, "manifest.json"), manifest);
  const writeInterface = (manifest: JsonValue) =>
    writeJson(
      path.join(repoPath, "interfaces", "foo", "manifest.json"),
      manifest,
    );

  it("loads a catalog that lists only interfaces", async () => {
    writeCatalog({ interfaces: { "@scope/foo": "foo" } });
    const manifest = await gitOps.loadManifestFromGit(GIT_URL);
    expect(manifest.interfaces).to.deep.equal({ "@scope/foo": "foo" });
  });

  it("loads requested interfaces and skips missing ones", async () => {
    writeCatalog({ interfaces: {}, starredInterfaces: [], templates: [] });
    writeInterface({
      description: "foo",
      package: "@antelopejs/foo",
      modules: [],
    });

    const infos = await gitOps.loadInterfacesFromGit(GIT_URL, [
      "foo",
      "missing",
    ]);

    expect(Object.keys(infos)).to.deep.equal(["foo"]);
    expect(infos.foo.name).to.equal("foo");
  });

  it("propagates a git command failure when loading the catalog", async () => {
    const cloneError = new Error("git clone failed");
    executeFileStub.rejects(cloneError);

    expect(await rejectionOf(gitOps.loadManifestFromGit(GIT_URL))).to.equal(
      cloneError,
    );
  });

  it("re-clones when updating an incomplete cache fails and propagates a sparse-checkout ExecError", async () => {
    const sparseError = new ExecError({
      command: "git sparse-checkout add manifest.json --skip-checks",
      stdout: "",
      stderr: "sparse failed",
      code: 1,
    });
    executeFileStub.callsFake(async (_file: string, args: string[]) => {
      if (args.includes("fetch")) {
        throw new ExecError({
          command: "git fetch",
          stdout: "",
          stderr: "fetch failed",
          code: 1,
        });
      }
      if (args[0] === "sparse-checkout") {
        throw sparseError;
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    expect(await rejectionOf(gitOps.loadManifestFromGit(GIT_URL))).to.equal(
      sparseError,
    );
  });

  it("refuses a template without a repository", async () => {
    writeCatalog({
      interfaces: {},
      starredInterfaces: [],
      templates: [{ name: "Blank", branch: "main" }],
    });
    const error = await rejectionOf(gitOps.loadManifestFromGit(GIT_URL));
    expect(error.message).to.match(
      /templates\[0\]\.repository must be a string/,
    );
  });

  it("refuses an implementation whose source type no loader knows", async () => {
    writeCatalog({ interfaces: {}, starredInterfaces: [], templates: [] });
    writeInterface({
      description: "foo",
      package: "@scope/foo",
      modules: [{ name: "foo-impl", source: { type: "svn" } }],
    });
    const error = await rejectionOf(
      gitOps.loadInterfacesFromGit(GIT_URL, ["foo"]),
    );
    expect(error.message).to.match(/modules\[0\]\.source\.type must be one of/);
  });

  it("reads an interface manifest that is not an object as one with no implementations", async () => {
    writeCatalog({ interfaces: {}, starredInterfaces: [], templates: [] });
    writeInterface(5);
    const { foo } = await gitOps.loadInterfacesFromGit(GIT_URL, ["foo"]);
    expect(foo.manifest.modules ?? []).to.deep.equal([]);
  });
});
