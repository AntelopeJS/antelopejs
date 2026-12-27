import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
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
});
