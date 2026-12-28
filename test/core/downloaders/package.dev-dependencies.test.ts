import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";

import {
  DownloaderRegistry,
  registerPackageDownloader,
} from "../../../src/core/downloaders";
import { NodeFileSystem } from "../../../src/core/filesystem";
import {
  ModuleCache,
  type ModuleLockMode,
  type ModuleLockRecord,
  ModuleLockStore,
} from "../../../src/core/modules";
import {
  ExecuteCMD,
  getModuleCacheInstallCommand,
} from "../../../src/core/output";
import type { JsonValue } from "../../helpers/json";
import { writeTarball } from "../../helpers/tarball";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
  writeJson,
} from "../../helpers/temp";

const INSTALL_TIMEOUT_MS = 120_000;
const TARBALL = "pkg-1.0.0.tgz";
const KEY = { package: "pkg", version: "1.0.0" };
const PNPM_LOCKFILE = "pnpm-lock.yaml";

/** A package of the public registry without dependencies, as pnpm resolves a peer there even when it does not install it. */
const PEER = { picocolors: "1.1.1" };

const MANIFEST = {
  name: "pkg",
  version: "1.0.0",
  dependencies: { dep: "file:./vendor/dep" },
  devDependencies: { tool: "file:./vendor/tool" },
};

describe("PackageDownloader and the devDependencies of a module", function () {
  this.timeout(INSTALL_TIMEOUT_MS);
  let root: string;
  let store: ModuleLockStore;

  async function packAndInstall(
    manifest: JsonValue,
    mode: ModuleLockMode,
  ): Promise<string> {
    const pack = path.join(root, "pack");
    const fs = new NodeFileSystem();
    await fs.mkdir(pack, { recursive: true });
    writeTarball(path.join(pack, TARBALL), {
      "package/package.json": JSON.stringify(manifest),
      "package/vendor/dep/package.json": '{"name":"dep","version":"1.0.0"}',
      "package/vendor/tool/package.json": '{"name":"tool","version":"1.0.0"}',
    });
    const cache = new ModuleCache(path.join(root, "cache"), fs);
    await cache.load();
    const registry = new DownloaderRegistry();
    registerPackageDownloader(registry, {
      fs,
      exec: (command, options) =>
        command.startsWith("npm pack")
          ? Promise.resolve({ stdout: TARBALL, stderr: "", code: 0 })
          : ExecuteCMD(command, options),
      getTemp: async () => pack,
      lock: { store, mode },
    });
    const [loaded] = await registry.load(path.join(root, "project"), cache, {
      type: "package",
      ...KEY,
      id: "pkg",
    });
    return loaded.folder;
  }

  async function lockOfEarlierCore(
    manifest: JsonValue,
  ): Promise<ModuleLockRecord> {
    const folder = path.join(root, "earlier");
    writeJson(path.join(folder, "package.json"), manifest);
    for (const name of ["dep", "tool"]) {
      writeJson(path.join(folder, "vendor", name, "package.json"), {
        name,
        version: "1.0.0",
      });
    }
    const command = await getModuleCacheInstallCommand(folder);
    await ExecuteCMD(command, { cwd: folder });
    const content = readText(path.join(folder, PNPM_LOCKFILE));
    return { ...KEY, lockfile: PNPM_LOCKFILE, content };
  }

  function installs(folder: string, name: string): boolean {
    return existsSync(path.join(folder, "node_modules", name, "package.json"));
  }

  beforeEach(() => {
    root = makeTempDir("ajs-package-dev-dependencies-");
    store = new ModuleLockStore(path.join(root, "project"));
  });

  afterEach(() => {
    cleanupTempDir(root);
  });

  for (const packageManager of ["npm", "pnpm"]) {
    it(`records a lock without them, which a frozen install replays, for ${packageManager}`, async () => {
      const manifest = { ...MANIFEST, packageManager };

      await packAndInstall(manifest, "record");
      const recorded = await store.read(KEY);
      cleanupTempDir(path.join(root, "cache"));
      const folder = await packAndInstall(manifest, "frozen");

      expect(recorded?.content).to.include("vendor/dep");
      expect(recorded?.content).to.not.include("tool");
      expect(installs(folder, "dep")).to.equal(true);
    });
  }

  it("replays the lock of an earlier core that lists them, for pnpm", async () => {
    const manifest = { ...MANIFEST, packageManager: "pnpm" };
    const recorded = await lockOfEarlierCore(manifest);
    expect(recorded.content).to.include("vendor/tool");
    await store.write(recorded);

    const folder = await packAndInstall(manifest, "frozen");

    expect(installs(folder, "dep")).to.equal(true);
    expect(await store.read(KEY)).to.deep.equal(recorded);
  });

  it("keeps them for an override that takes its version from one, for pnpm", async () => {
    const folder = await packAndInstall(
      {
        ...MANIFEST,
        packageManager: "pnpm",
        pnpm: { overrides: { tool: "$tool" } },
      },
      "record",
    );

    expect(installs(folder, "dep")).to.equal(true);
  });

  it("leaves out a peer dependency they also list, for pnpm", async () => {
    const folder = await packAndInstall(
      {
        ...MANIFEST,
        packageManager: "pnpm",
        devDependencies: PEER,
        peerDependencies: PEER,
      },
      "record",
    );

    expect(installs(folder, "dep")).to.equal(true);
    expect(installs(folder, "picocolors")).to.equal(false);
  });

  it("installs a dependency they also list, and ignores one that cannot be resolved, for npm", async () => {
    const folder = await packAndInstall(
      {
        ...MANIFEST,
        packageManager: "npm",
        devDependencies: { dep: "file:./vendor/dep", tool: "workspace:*" },
      },
      "record",
    );

    expect(installs(folder, "dep")).to.equal(true);
  });
});
