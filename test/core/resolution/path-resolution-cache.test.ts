import { expect } from "chai";
import fs from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  clearPathResolutionCache,
  createLoadedFileMatcher,
  getPathResolutionCacheGeneration,
  isPathWithin,
} from "../../../src/utils";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

const FILE_COUNT = 40;
const ROOT_COUNT = 8;

interface LinkedRootsFixture {
  dir: string;
  roots: string[];
  files: string[];
}

function createLinkedRoots(): LinkedRootsFixture {
  const dir = makeTempDir("ajs-path-cache-");
  const roots = Array.from({ length: ROOT_COUNT }, (_, rootIndex) => {
    const target = path.join(dir, "store", `root-${rootIndex}`);
    const link = path.join(dir, "node_modules", `root-${rootIndex}`);
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, "dir");
    return link;
  });
  const files = Array.from({ length: FILE_COUNT }, (_, fileIndex) => {
    const file = path.join(
      dir,
      "store",
      `root-${fileIndex % ROOT_COUNT}`,
      `file-${fileIndex}.js`,
    );
    fs.writeFileSync(file, "");
    return file;
  });
  return { dir, roots, files };
}

describe("path resolution cache", () => {
  let fixture: LinkedRootsFixture;
  let realpathSpy: sinon.SinonSpy;

  beforeEach(() => {
    fixture = createLinkedRoots();
    clearPathResolutionCache();
    realpathSpy = sinon.spy(fs, "realpathSync");
  });

  afterEach(() => {
    realpathSpy.restore();
    clearPathResolutionCache();
    cleanupTempDir(fixture.dir);
  });

  it("calls realpath at most once per distinct path when matching N files against M roots", () => {
    const ownedFiles = fixture.files.filter((file) =>
      fixture.roots.some((root) => isPathWithin(file, root)),
    );
    fixture.files.forEach((file) =>
      fixture.roots.forEach((root) => isPathWithin(file, root)),
    );

    expect(ownedFiles).to.deep.equal(fixture.files);
    expect(realpathSpy.callCount).to.be.greaterThan(0);
    expect(realpathSpy.callCount).to.be.at.most(FILE_COUNT + ROOT_COUNT);
  });

  it("resolves paths again once the cache is cleared", () => {
    const [file] = fixture.files;
    const [root] = fixture.roots;
    isPathWithin(file, root);
    const firstPassCalls = realpathSpy.callCount;
    const generation = getPathResolutionCacheGeneration();

    clearPathResolutionCache();
    isPathWithin(file, root);

    expect(getPathResolutionCacheGeneration()).to.equal(generation + 1);
    expect(firstPassCalls).to.be.greaterThan(0);
    expect(realpathSpy.callCount).to.equal(firstPassCalls * 2);
  });

  it("follows a retargeted symlink after the cache is cleared", () => {
    const [root] = fixture.roots;
    const file = fixture.files[0];
    const movedTarget = path.join(fixture.dir, "store", "moved");
    fs.mkdirSync(movedTarget);
    expect(isPathWithin(file, root)).to.equal(true);

    fs.rmSync(root);
    fs.symlinkSync(movedTarget, root, "dir");
    clearPathResolutionCache();

    expect(isPathWithin(file, root)).to.equal(false);
  });

  it("does not cache paths that do not exist yet", () => {
    const [file] = fixture.files;
    const pendingLink = path.join(fixture.dir, "node_modules", "pending");
    expect(isPathWithin(file, pendingLink)).to.equal(false);

    fs.symlinkSync(path.dirname(file), pendingLink, "dir");

    expect(isPathWithin(file, pendingLink)).to.equal(true);
  });
});

function useLoaderSettings(env: NodeJS.ProcessEnv, execArgv: string[]): void {
  const {
    NODE_OPTIONS: _options,
    NODE_PRESERVE_SYMLINKS: _preserve,
    ...rest
  } = process.env;
  sinon.stub(process, "env").value({ ...rest, ...env });
  sinon.stub(process, "execArgv").value(execArgv);
}

describe("loaded file matcher", () => {
  let fixture: LinkedRootsFixture;

  beforeEach(() => {
    fixture = createLinkedRoots();
    clearPathResolutionCache();
  });

  afterEach(() => {
    sinon.restore();
    clearPathResolutionCache();
    cleanupTempDir(fixture.dir);
  });

  it("matches a file loaded by its real path against a folder named by its link", () => {
    const [root] = fixture.roots;
    const [file] = fixture.files;

    expect(createLoadedFileMatcher(root)(file)).to.equal(true);
  });

  it("matches every loaded file against the filesystem root", () => {
    const [file] = fixture.files;

    expect(createLoadedFileMatcher(path.parse(file).root)(file)).to.equal(true);
  });

  it("ignores the case of a folder only where path.relative does", () => {
    const [file] = fixture.files;
    const folder = path.join(fixture.dir, "STORE");
    const ignoresCase = path.relative("a", "A") === "";

    expect(createLoadedFileMatcher(folder)(file)).to.equal(ignoresCase);
  });

  const realPathSettings: [string, string[]][] = [
    ["no flag", []],
    ["--preserve-symlinks-main", ["--preserve-symlinks-main"]],
  ];
  for (const [label, execArgv] of realPathSettings) {
    it(`touches the filesystem for no loaded file with ${label}`, () => {
      useLoaderSettings({}, execArgv);
      const isLoaded = createLoadedFileMatcher(fixture.roots[0]);
      const spies = [
        sinon.spy(fs, "realpathSync"),
        sinon.spy(fs.realpathSync, "native"),
        sinon.spy(fs, "statSync"),
        sinon.spy(fs, "lstatSync"),
      ];

      fixture.files.forEach((file) => isLoaded(file));

      expect(spies.map((spy) => spy.callCount)).to.deep.equal([0, 0, 0, 0]);
    });
  }

  const preserveSymlinksSettings: [string, NodeJS.ProcessEnv, string[]][] = [
    ["NODE_PRESERVE_SYMLINKS=1", { NODE_PRESERVE_SYMLINKS: "1" }, []],
    ["--preserve-symlinks=true", {}, ["--preserve-symlinks=true"]],
    ["--preserve-symlinks", {}, ["--preserve-symlinks"]],
    ["--preserve_symlinks", {}, ["--preserve_symlinks"]],
    ["NODE_OPTIONS and a value", { NODE_OPTIONS: "--preserve-symlinks=1" }, []],
    [
      "NODE_OPTIONS",
      { NODE_OPTIONS: "--max-old-space-size=512 --preserve-symlinks" },
      [],
    ],
  ];
  for (const [label, env, execArgv] of preserveSymlinksSettings) {
    it(`matches a file the loader keeps under its link path with ${label}`, () => {
      const [file] = fixture.files;
      const realRoot = path.dirname(file);
      const linkedFile = path.join(fixture.roots[0], path.basename(file));
      useLoaderSettings(env, execArgv);

      expect(createLoadedFileMatcher(realRoot)(linkedFile)).to.equal(true);
    });
  }
});
