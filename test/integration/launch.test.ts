import { expect } from "chai";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import launch, { ModuleManager } from "../../src";
import { createConfigVariableGraphProject } from "../helpers/config-variable-project";
import { createModule, writeProjectConfig } from "../helpers/launch-project";

describe("Launch Function", () => {
  it("boots when a variable consumer serves an interface awaited during construct, so construction does not wait on the variable graph", async () => {
    const projectFolder = await createConfigVariableGraphProject({
      provideBody: '  return { API_PUBLIC_BASE_URL: "http://127.0.0.1:5010" };',
      recordEvent:
        '(event) => require("node:fs").appendFileSync(require("node:path").join(__dirname, "../order.log"), event + ",")',
    });
    const orderFile = path.join(projectFolder, "order.log");
    try {
      const manager = await launch(projectFolder);

      const order = (await fs.readFile(orderFile, "utf8")).split(",");
      expect(order).to.include("dms:http://127.0.0.1:5010");
      expect(order).to.include("added:dms-api");

      await manager.stopAll();
      await manager.destroyAll();
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});

describe("Launch Function", () => {
  it("should return ModuleManager instance", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-project-"),
    );
    try {
      const modulePath = path.join(projectFolder, "module-a");
      await createModule(modulePath, "module-a");

      await writeProjectConfig(projectFolder, {
        name: "test-project",
        modules: {
          "module-a": {
            source: { type: "local", path: "./module-a", main: "index.js" },
          },
        },
      });

      const manager = await launch(projectFolder);
      expect(manager).to.be.instanceOf(ModuleManager);

      await manager.stopAll();
      await manager.destroyAll();
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("should load modules from antelope.config.ts", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-project-"),
    );
    try {
      const moduleAPath = path.join(projectFolder, "module-a");
      const moduleBPath = path.join(projectFolder, "module-b");
      await createModule(moduleAPath, "module-a");
      await createModule(moduleBPath, "module-b");

      await writeProjectConfig(projectFolder, {
        name: "test-project",
        modules: {
          "module-a": {
            source: { type: "local", path: "./module-a", main: "index.js" },
          },
          "module-b": {
            source: { type: "local", path: "./module-b", main: "index.js" },
          },
        },
      });

      const manager = await launch(projectFolder);
      const modules = manager.listModules();
      expect(modules).to.include("module-a");
      expect(modules).to.include("module-b");

      await manager.stopAll();
      await manager.destroyAll();
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});

describe("Launch Function", () => {
  it("publishes a config variable before any module constructs", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-config-vars-"),
    );
    const orderFile = path.join(projectFolder, "order.log");
    const configFile = path.join(projectFolder, "consumer-config.json");
    try {
      const providerPath = path.join(projectFolder, "api");
      const consumerPath = path.join(projectFolder, "dms");
      await createModule(providerPath, "api");
      await createModule(consumerPath, "dms");
      await fs.writeFile(
        path.join(providerPath, "package.json"),
        JSON.stringify({
          name: "api",
          version: "1.0.0",
          main: "index.js",
          antelopeJs: { configVars: ["API_PORT"] },
        }),
      );
      await fs.writeFile(
        path.join(providerPath, "index.js"),
        `const fs = require("node:fs");
exports.provide = async () => {
  fs.appendFileSync(${JSON.stringify(orderFile)}, "provide:api,");
  return { API_PORT: 5010 };
};
exports.construct = async () => {
  fs.appendFileSync(${JSON.stringify(orderFile)}, "construct:api,");
};
`,
      );
      await fs.writeFile(
        path.join(consumerPath, "index.js"),
        `const fs = require("node:fs");
exports.construct = async (config) => {
  fs.appendFileSync(${JSON.stringify(orderFile)}, "construct:dms,");
  fs.writeFileSync(${JSON.stringify(configFile)}, JSON.stringify(config));
};
`,
      );

      await writeProjectConfig(projectFolder, {
        name: "config-vars-project",
        modules: {
          api: {
            source: { type: "local", path: "./api", main: "index.js" },
          },
          dms: {
            source: { type: "local", path: "./dms", main: "index.js" },
            config: {
              apiBaseUrl: "http://127.0.0.1:${@api.API_PORT}",
              servers: [{ port: "${@api.API_PORT}" }],
            },
          },
        },
      });

      const manager = await launch(projectFolder);

      const order = (await fs.readFile(orderFile, "utf8")).split(",");
      expect(order[0]).to.equal("provide:api");
      expect(order.slice(1, 3).sort()).to.deep.equal([
        "construct:api",
        "construct:dms",
      ]);
      expect(JSON.parse(await fs.readFile(configFile, "utf8"))).to.deep.equal({
        apiBaseUrl: "http://127.0.0.1:5010",
        servers: [{ port: 5010 }],
      });

      await manager.stopAll();
      await manager.destroyAll();
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});
