import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import { commandsProjectModulesLocksModule as moduleLocks } from "../../../../../src/cli";
import {
  DownloaderRegistry,
  registerPackageDownloader,
} from "../../../../../src/core/downloaders";
import { ModuleCache, ModuleLockStore } from "../../../../../src/core/modules";
import { getProcessUi } from "../../../../../src/core/output";
import { fakeNpm } from "../../../../helpers/fake-npm";
import {
  startIdleProcess,
  thisProcess,
} from "../../../../helpers/cache-leases";
import { InMemoryFileSystem } from "../../../../helpers/in-memory-filesystem";

const PROJECT = "/project";
const CONFIG = { name: "proj", cacheFolder: "/cache" };

function packageModule(name: string, version: string) {
  return {
    id: name,
    source: { type: "package", package: name, version } as const,
  };
}

async function createRefreshContext(fs: InMemoryFileSystem) {
  const cache = new ModuleCache("/cache", fs);
  await cache.load();
  const store = new ModuleLockStore(PROJECT, fs);
  const registry = new DownloaderRegistry();
  registerPackageDownloader(registry, {
    fs,
    ...fakeNpm(fs, (name, version) => `resolved ${name}@${version} today`),
    lock: { store, mode: "refresh" },
  });
  return { project: PROJECT, cache, registry, store };
}

describe("project modules behavior: refreshModuleLocks", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("records the lock each module resolves to and reports the added and changed ones", async () => {
    const message = sinon.stub(getProcessUi(), "message");
    const fs = new InMemoryFileSystem();
    const context = await createRefreshContext(fs);
    await context.store.write({
      package: "kept",
      version: "1.0.0",
      lockfile: "pnpm-lock.yaml",
      content: "resolved kept@1.0.0 today",
    });
    await context.store.write({
      package: "moved",
      version: "2.0.0",
      lockfile: "pnpm-lock.yaml",
      content: "resolved moved@2.0.0 last year",
    });

    const refreshed = await moduleLocks.refreshModuleLocks(
      PROJECT,
      CONFIG,
      [
        packageModule("kept", "1.0.0"),
        packageModule("moved", "2.0.0"),
        packageModule("fresh", "3.0.0"),
      ],
      context,
    );

    expect(
      refreshed.map(({ key, change }) => [key.package, change]),
    ).to.deep.equal([
      ["kept", "unchanged"],
      ["moved", "changed"],
      ["fresh", "added"],
    ]);
    expect(
      await fs.readFileString(
        `${PROJECT}/antelope-lock/moved@2.0.0/pnpm-lock.yaml`,
      ),
    ).to.equal("resolved moved@2.0.0 today");
    expect(
      await fs.readFileString(
        `${PROJECT}/antelope-lock/fresh@3.0.0/pnpm-lock.yaml`,
      ),
    ).to.equal("resolved fresh@3.0.0 today");
    const reported = message.args
      .map(([, text]) => text)
      .filter((text) => text.includes("antelope-lock"));
    expect(reported).to.have.length(2);
    expect(
      reported.filter((text) => text.includes("kept@1.0.0")),
    ).to.deep.equal([]);
    expect(
      reported.filter((text) => text.includes("moved@2.0.0")),
    ).to.have.length(1);
    expect(
      reported.filter((text) => text.includes("moved@2.0.0"))[0],
    ).to.include("changed");
    expect(
      reported.filter((text) => text.includes("fresh@3.0.0"))[0],
    ).to.include("added");
  });

  it("reports the unchanged lock of a version with build metadata as unchanged", async () => {
    sinon.stub(getProcessUi(), "message");
    const context = await createRefreshContext(new InMemoryFileSystem());
    const refresh = () =>
      moduleLocks.refreshModuleLocks(
        PROJECT,
        CONFIG,
        [packageModule("built", "1.0.0+b1")],
        context,
      );
    await refresh();

    const [refreshed] = await refresh();

    expect(refreshed.change).to.equal("unchanged");
  });

  it("warns that a module whose install writes no lockfile has none to record, and records none", async () => {
    const message = sinon.stub(getProcessUi(), "message");
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();
    const store = new ModuleLockStore(PROJECT, fs);
    const npm = fakeNpm(fs, () => "never kept");
    const registry = new DownloaderRegistry();
    registerPackageDownloader(registry, {
      fs,
      ...npm,
      exec: async (command, options) => {
        const result = await npm.exec(command, options);
        if (!command.startsWith("npm pack")) {
          await fs.rm(path.join(options.cwd ?? "", "pnpm-lock.yaml"));
        }
        return result;
      },
      lock: { store, mode: "refresh" },
    });

    const refreshed = await moduleLocks.refreshModuleLocks(
      PROJECT,
      CONFIG,
      [packageModule("bare", "1.0.0")],
      { project: PROJECT, cache, registry, store },
    );

    expect(refreshed.map(({ change }) => change)).to.deep.equal(["missing"]);
    expect(await store.versions("bare")).to.deep.equal([]);
    expect(
      message.calledWith("warn", "No lockfile to record for bare@1.0.0"),
    ).to.equal(true);
  });
});

describe("project modules behavior: refreshModuleLocks on a folder in use", () => {
  afterEach(() => {
    sinon.restore();
  });

  for (const version of ["1.0.0", "1.0.0+b1"]) {
    it(`reports a module whose folder another live run uses as kept, not as resolved again (${version})`, async () => {
      const message = sinon.stub(getProcessUi(), "message");
      const other = await startIdleProcess();
      try {
        const fs = new InMemoryFileSystem();
        await fs.writeFile(
          "/cache/used@1.0.0/package.json",
          JSON.stringify({ name: "used", version }),
        );
        await fs.writeFile(
          "/cache/used@1.0.0/pnpm-lock.yaml",
          "resolved used@1.0.0 last year",
        );
        await fs.writeFile(
          "/cache/manifest.json",
          JSON.stringify({ "used@1.0.0": version }),
        );
        await fs.writeFile(
          "/cache/.leases/other.json",
          JSON.stringify({
            ...thisProcess(),
            pid: other.pid,
            entries: ["used@1.0.0"],
          }),
        );
        const context = await createRefreshContext(fs);

        const refreshed = await moduleLocks.refreshModuleLocks(
          PROJECT,
          CONFIG,
          [packageModule("used", version)],
          context,
        );

        expect(refreshed.map(({ change }) => change)).to.deep.equal(["kept"]);
        expect(moduleLocks.isChangedLock(refreshed[0])).to.equal(false);
        const texts = message.args.map(([, text]) => String(text));
        expect(
          texts.some(
            (text) => text.includes("used@1.0.0") && text.includes("in use"),
          ),
        ).to.equal(true);
      } finally {
        await other.stop();
      }
    });
  }
});

describe("project modules behavior: repeated lock refresh", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("reports a subsequent refresh with different lockfile content as changed", async () => {
    sinon.stub(getProcessUi(), "message");
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();
    const store = new ModuleLockStore(PROJECT, fs);
    let generation = 1;
    const registry = new DownloaderRegistry();
    registerPackageDownloader(registry, {
      fs,
      ...fakeNpm(
        fs,
        (name, version) => `resolved ${name}@${version} gen-${generation}`,
      ),
      lock: { store, mode: "refresh" },
    });
    const context = { project: PROJECT, cache, registry, store };

    const [first] = await moduleLocks.refreshModuleLocks(
      PROJECT,
      CONFIG,
      [packageModule("evolving", "1.0.0")],
      context,
    );
    generation = 2;
    const [second] = await moduleLocks.refreshModuleLocks(
      PROJECT,
      CONFIG,
      [packageModule("evolving", "1.0.0")],
      context,
    );

    expect(first.change).to.equal("added");
    expect(second.change).to.equal("changed");
  });
});
