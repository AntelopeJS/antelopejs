import type {
  AntelopeConfig,
  AntelopeModuleConfig,
} from "@antelopejs/interface-core/config";
import { expect } from "chai";
import assert from "node:assert/strict";
import sinon from "sinon";

import {
  ConfigLoader,
  tsConfigFileModule as tsConfigFile,
} from "../../../src/core/config";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

describe("ConfigLoader on environments, overrides and module files", () => {
  let fs: InMemoryFileSystem;

  async function load(
    config: Omit<AntelopeConfig, "cacheFolder">,
    environment?: string,
    variables: Record<string, string> = {},
  ) {
    sinon.stub(tsConfigFile, "loadTsConfigFile").resolves(config);
    return new ConfigLoader(fs).load(
      "/project",
      environment,
      undefined,
      (name) => new Map(Object.entries(variables)).get(name),
    );
  }

  beforeEach(async () => {
    fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "");
  });
  afterEach(() => sinon.restore());

  it("keeps the version of a shorthand module the environment configures", async () => {
    const { modules } = await load(
      {
        name: "app",
        modules: { api: "^1.0.0" },
        environments: {
          production: { modules: { api: { config: { port: 8080 } } } },
        },
      },
      "production",
    );

    expect(modules.api).to.deep.include({
      source: { type: "package", package: "api", version: "^1.0.0" },
      config: { port: 8080 },
    });
  });

  it("gives a package source of the base the version the environment names", async () => {
    const source = { type: "package", package: "@acme/api" } as const;
    const base = { source: { ...source, version: "1.0.0" }, config: { a: 1 } };
    const own = { ...source, version: "3.0.0" };
    const production = {
      bumped: { version: "2.0.0" },
      replaced: { version: "2.0.0", source: own },
    };
    const config = {
      name: "app",
      modules: { bumped: base, replaced: base },
      environments: { production: { modules: production } },
    };
    const { modules } = await load(config, "production");

    expect(modules.bumped).to.deep.include({
      source: { ...source, version: "2.0.0" },
      config: { a: 1 },
    });
    expect(modules.replaced.source).to.deep.equal(own);
  });

  it("skips an override into a module that only another environment declares", async () => {
    const config = {
      name: "app",
      environments: { production: { modules: { db: { version: "1.0.0" } } } },
      envOverrides: { DB_URL: "modules.db.config.url" },
    };

    expect(
      (await load(config, undefined, { DB_URL: "x" })).modules,
    ).to.deep.equal({});
    sinon.restore();
    expect(
      (await load(config, "production", { DB_URL: "x" })).modules.db.config,
    ).to.deep.equal({ url: "x" });
  });

  const overridingApi = (
    field: string,
    module: string | AntelopeModuleConfig,
  ) => ({
    name: "app",
    modules: { api: module },
    envOverrides: { API: `modules.api.${field}` },
  });

  for (const module of ["1.0.0", { version: "1.0.0" }]) {
    it(`sets the version of a module declared as ${JSON.stringify(module)}`, async () => {
      const { modules } = await load(
        overridingApi("version", module),
        undefined,
        {
          API: "2.0.0",
        },
      );

      expect(modules.api.source).to.deep.equal({
        type: "package",
        package: "api",
        version: "2.0.0",
      });
    });
  }

  it("refuses to disable a module instead of loading it anyway", async () => {
    const config = overridingApi("disabled", { version: "1.0.0" });
    await assert.rejects(
      load(config, undefined, { API: "true" }),
      /cannot disable a module/,
    );
    sinon.restore();
    expect(
      (await load(config, undefined, { API: "false" })).modules,
    ).to.have.property("api");
  });

  const plainConfig = { name: "app", modules: { api: "1.0.0" } };

  it("names the file that is not valid JSON", async () => {
    await fs.writeFile("/project/antelope.api.json", "{port: 1}");
    await assert.rejects(load(plainConfig), /antelope\.api\.json/);
  });

  it("reads a file that starts with a byte order mark", async () => {
    await fs.writeFile("/project/antelope.api.json", '\uFEFF{"port":1}');

    expect((await load(plainConfig)).modules.api.config).to.deep.equal({
      port: 1,
    });
  });
});

describe("ConfigLoader on a version an environment gives a module", () => {
  afterEach(() => sinon.restore());

  it("warns when the module has no package source, which has none to replace", async () => {
    const local = { type: "local", path: "./api" } as const;
    const git = { type: "git", remote: "https://example.com/api.git" } as const;
    const packaged = { type: "package", package: "api", version: "1" } as const;
    const bump = { version: "2.0.0" };
    const production = {
      local: bump,
      git: bump,
      packaged: bump,
      moved: { source: packaged, ...bump },
      shorthand: bump,
      disabled: { disabled: true, ...bump },
      added: bump,
    };
    sinon.stub(tsConfigFile, "loadTsConfigFile").resolves({
      name: "app",
      modules: {
        local: { source: local },
        git: { source: git },
        packaged: { source: packaged },
        moved: { source: local },
        shorthand: "1.0.0",
        disabled: { source: local },
        other: { source: local },
      },
      environments: {
        production: { modules: production },
        staging: { modules: { other: bump } },
      },
    });
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "");
    const warnings: string[] = [];
    const { modules } = await new ConfigLoader(fs).load(
      "/project",
      "production",
      undefined,
      undefined,
      (warning) => warnings.push(warning),
    );

    const reported = /'(\w+)' sets .* module '(\w+)'.* a '(\w+)' source, and/;
    expect(
      warnings.map((warning) => reported.exec(warning)?.slice(1)),
    ).to.deep.equal([
      ["production", "local", "local"],
      ["production", "git", "git"],
    ]);
    expect(modules.git.source).to.deep.equal(git);
    expect(modules.moved.source).to.include(packaged);
  });
});
