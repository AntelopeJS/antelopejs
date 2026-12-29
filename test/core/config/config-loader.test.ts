import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import { promises as nodeFs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";

import {
  ConfigLoader,
  tsConfigFileModule as tsConfigFile,
} from "../../../src/core/config";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

const MODULE_DOCUMENTS = [
  ["null", "null", {}],
  ["a number", "5", {}],
  ["an empty array", "[]", {}],
  ["a string", '"ab"', { 0: "a", 1: "b" }],
  ["an array", '[1,{"x":2}]', { 0: 1, 1: { x: 2 } }],
  [
    "numbers past the double range",
    '{"host":"h","limit":1e999,"floor":-1e999}',
    {
      host: "h",
      limit: Number.POSITIVE_INFINITY,
      floor: Number.NEGATIVE_INFINITY,
    },
  ],
] as const;

type MockConfig = Omit<AntelopeConfig, "cacheFolder"> & {
  cacheFolder?: string | null;
};

function useConfigLoader() {
  let fs!: InMemoryFileSystem;
  let loader!: ConfigLoader;
  let loadTsConfigFileStub!: sinon.SinonStub;

  beforeEach(() => {
    fs = new InMemoryFileSystem();
    loader = new ConfigLoader(fs);
    loadTsConfigFileStub = sinon.stub(tsConfigFile, "loadTsConfigFile");
  });

  afterEach(() => {
    sinon.restore();
  });

  return {
    get fs() {
      return fs;
    },
    get loader() {
      return loader;
    },
    get loadTsConfigFileStub() {
      return loadTsConfigFileStub;
    },
    async mockTsConfig(config: MockConfig): Promise<void> {
      await fs.writeFile("/project/antelope.config.ts", "");
      loadTsConfigFileStub.resolves(config);
    },
  };
}

describe("ConfigLoader load", () => {
  const ctx = useConfigLoader();

  it("loads basic config", async () => {
    await ctx.mockTsConfig({
      name: "test-project",
      modules: {
        "my-module": "1.0.0",
      },
    });

    const config = await ctx.loader.load("/project");

    expect(config.name).to.equal("test-project");
    expect(config.modules["my-module"]).to.deep.include({
      source: { type: "package", package: "my-module", version: "1.0.0" },
    });
  });

  it("merges environment config", async () => {
    await ctx.mockTsConfig({
      name: "test-project",
      cacheFolder: ".cache",
      environments: {
        production: {
          cacheFolder: "/var/cache",
        },
      },
    });

    const config = await ctx.loader.load("/project", "production");

    expect(config.cacheFolder).to.equal("/var/cache");
  });

  it("keeps config variable references verbatim through the whole load", async () => {
    await ctx.mockTsConfig({
      name: "test",
      modules: {
        api: "1.0.0",
        dms: {
          version: "1.0.0",
          config: {
            apiBaseUrl: "http://127.0.0.1:${@api.API_PORT}",
            servers: [{ port: "${@api.API_PORT}" }],
          },
        },
      },
      envOverrides: { DMS_HOST: "modules.dms.config.host" },
      environments: {
        production: {
          modules: {
            dms: {
              config: { publicUrl: "https://example.com:${@api.API_PORT}" },
            },
          },
        },
      },
    });
    await ctx.fs.writeFile(
      "/project/antelope.dms.json",
      JSON.stringify({
        sidecarUrl: "http://127.0.0.1:${@api.API_PORT}/v1",
      }),
    );
    process.env.DMS_HOST = "dms.internal";

    try {
      const config = await ctx.loader.load("/project", "production");

      expect(config.modules.dms.config).to.deep.equal({
        apiBaseUrl: "http://127.0.0.1:${@api.API_PORT}",
        servers: [{ port: "${@api.API_PORT}" }],
        publicUrl: "https://example.com:${@api.API_PORT}",
        sidecarUrl: "http://127.0.0.1:${@api.API_PORT}/v1",
        host: "dms.internal",
      });
    } finally {
      delete process.env.DMS_HOST;
    }
  });

  it("processes template strings", async () => {
    await ctx.mockTsConfig({
      name: "my-app",
      cacheFolder: "${name}/.cache",
    });

    const config = await ctx.loader.load("/project");

    expect(config.cacheFolder).to.equal("my-app/.cache");
  });

  it("ignores an environment name that only exists on the prototype of environments", async () => {
    const environments: Record<string, { cacheFolder: string }> = {};
    Object.setPrototypeOf(environments, {
      constructor: { cacheFolder: "/inherited" },
    });
    await ctx.mockTsConfig({
      name: "test-project",
      cacheFolder: ".cache",
      environments,
    });

    const config = await ctx.loader.load("/project", "constructor");

    expect(config.cacheFolder).to.equal(".cache");
  });
});

describe("ConfigLoader merging", () => {
  const ctx = useConfigLoader();

  it("loads module-specific config files", async () => {
    await ctx.mockTsConfig({
      name: "test",
      modules: { database: "1.0.0" },
    });
    await ctx.fs.writeFile(
      "/project/antelope.database.json",
      JSON.stringify({
        host: "localhost",
        port: 5432,
      }),
    );

    const config = await ctx.loader.load("/project");

    expect(config.modules.database.config).to.deep.equal({
      host: "localhost",
      port: 5432,
    });
  });

  for (const [label, document, expected] of MODULE_DOCUMENTS) {
    it(`loads a module config file holding ${label} as the historic merge does`, async () => {
      await ctx.mockTsConfig({
        name: "test",
        modules: { database: { version: "1.0.0", config: { base: 1 } } },
      });
      await ctx.fs.writeFile("/project/antelope.database.json", document);

      const config = await ctx.loader.load("/project");

      expect(config.modules.database.config).to.deep.equal({
        base: 1,
        ...expected,
      });
    });
  }

  class DeclaredSettings {
    own = 1;

    get inherited(): number {
      return this.own + 1;
    }
  }

  for (const [label, declared, expected] of [
    ["a string", "ab", { 0: "a", 1: "b" }],
    ["a number", 5, {}],
    ["a list", ["x", "y"], { 0: "x", 1: "y" }],
    ["null", null, {}],
    ["a class instance", new DeclaredSettings(), { own: 1 }],
    ["a function", Object.assign(() => 1, { flag: true }), { flag: true }],
  ] as const) {
    it(`merges a module config file into a declared config holding ${label} as the historic merge does`, async () => {
      await ctx.mockTsConfig({
        name: "test",
        modules: { database: { version: "1.0.0", config: declared } },
      });
      await ctx.fs.writeFile("/project/antelope.database.json", '{"extra":2}');

      const config = await ctx.loader.load("/project");

      expect(config.modules.database.config).to.deep.equal({
        ...expected,
        extra: 2,
      });
    });
  }
});

describe("ConfigLoader defaults and test section", () => {
  const ctx = useConfigLoader();

  it("defaults cacheFolder when missing", async () => {
    await ctx.mockTsConfig({
      name: "my-app",
      modules: {},
    });

    const config = await ctx.loader.load("/project");

    expect(config.cacheFolder).to.equal(".antelope/cache");
  });

  it("defaults cacheFolder when null", async () => {
    await ctx.mockTsConfig({
      name: "my-app",
      cacheFolder: null,
      modules: {},
    });

    const config = await ctx.loader.load("/project");

    expect(config.cacheFolder).to.equal(".antelope/cache");
  });

  it("preserves test section from config", async () => {
    const setupFn = async () => undefined;
    const cleanupFn = async () => {};
    await ctx.mockTsConfig({
      name: "test-project",
      modules: {},
      test: {
        folder: "specs",
        setup: setupFn,
        cleanup: cleanupFn,
      },
    });

    const config = await ctx.loader.load("/project");

    expect(config.test).to.deep.equal({
      folder: "specs",
      setup: setupFn,
      cleanup: cleanupFn,
    });
  });

  it("applies environment test overrides", async () => {
    const setupFn = async () => undefined;
    const cleanupFn = async () => {};
    await ctx.mockTsConfig({
      name: "test-project",
      modules: {},
      test: {
        folder: "specs",
        setup: setupFn,
        cleanup: cleanupFn,
      },
      environments: {
        production: {
          test: {
            folder: "e2e",
          },
        },
      },
    });

    const config = await ctx.loader.load("/project", "production");

    expect(config.test).to.deep.equal({
      folder: "e2e",
      setup: setupFn,
      cleanup: cleanupFn,
    });
  });

  it("returns undefined test when config has no test section", async () => {
    await ctx.mockTsConfig({
      name: "test-project",
      modules: {},
    });

    const config = await ctx.loader.load("/project");

    expect(config.test).to.equal(undefined);
  });
});

describe("ConfigLoader config source", () => {
  const ctx = useConfigLoader();

  it("passes environment to loadTsConfigFile", async () => {
    await ctx.mockTsConfig({
      name: "env-project",
      modules: {},
    });

    await ctx.loader.load("/project", "production");

    expect(ctx.loadTsConfigFileStub.calledOnce).to.equal(true);
    expect(ctx.loadTsConfigFileStub.firstCall.args[1]).to.equal("production");
  });

  it("loads config from explicit config path", async () => {
    await ctx.fs.writeFile("/other/my-config.ts", "");
    ctx.loadTsConfigFileStub.resolves({
      name: "explicit-path-project",
      modules: {},
    });

    const config = await ctx.loader.load(
      "/project",
      undefined,
      "/other/my-config.ts",
    );

    expect(config.name).to.equal("explicit-path-project");
    expect(ctx.loadTsConfigFileStub.calledOnce).to.equal(true);
    expect(ctx.loadTsConfigFileStub.firstCall.args[0]).to.equal(
      "/other/my-config.ts",
    );
  });

  it("throws when config file is missing", async () => {
    try {
      await ctx.loader.load("/project");
      expect.fail("should have thrown");
    } catch (error: any) {
      expect(error.message).to.include("antelope.config.ts");
    }
  });
});

describe("loadTsConfigFile", () => {
  it("loads the recommended config helper from the core copy", async () => {
    const root = await nodeFs.mkdtemp(path.join(os.tmpdir(), "ajs-config-"));
    const packageRoot = path.join(
      root,
      "node_modules",
      "@antelopejs",
      "interface-core",
    );
    const sourceRoot = path.dirname(
      require.resolve("@antelopejs/interface-core/package.json"),
    );
    const configPath = path.join(root, "antelope.config.ts");

    try {
      await nodeFs.mkdir(path.dirname(packageRoot), { recursive: true });
      await nodeFs.cp(sourceRoot, packageRoot, { recursive: true });
      await nodeFs.writeFile(
        configPath,
        `import { defineConfig } from "@antelopejs/interface-core/config";
export default defineConfig({
  name: require.resolve("@antelopejs/interface-core/config"),
  modules: {},
});`,
      );

      const loaded = await tsConfigFile.loadTsConfigFile(configPath);

      expect(path.normalize(loaded.name)).to.equal(
        require.resolve("@antelopejs/interface-core/config"),
      );
      expect(
        Object.keys(require.cache).some((entry) =>
          entry.startsWith(packageRoot),
        ),
      ).to.equal(false);
    } finally {
      await nodeFs.rm(root, { recursive: true, force: true });
    }
  });
});
