import type {
  AntelopeConfig,
  AntelopeModuleConfig,
} from "@antelopejs/interface-core/config";
import { expect } from "chai";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectModulesInstallCommand as cmdInstall,
  commonModule as common,
  gitOperationsModule as gitOps,
} from "../../../../../../src/cli";
import {
  CliError,
  InterfaceResolutionError,
} from "../../../../../../src/core/output";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
  writeJson,
} from "../../../../../helpers/temp";
import { rejectionOf } from "../../../fixtures";
import { stubTaskOutput } from "./install-fixtures";

const RUN_ONCE_COMMAND = `node -e "require('node:fs').mkdirSync('installed')"`;
const COUNT_RUN_COMMAND = `node -e "require('node:fs').appendFileSync('runs', '1')"`;
const INTERFACE = "@test-scope/interface-auth";
const WRITE_INTERFACE_COPY = `
const fs = require("node:fs");
const path = require("node:path");
const folder = path.join(process.cwd(), "node_modules", ${JSON.stringify(INTERFACE)});
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: ${JSON.stringify(INTERFACE)}, version: process.argv[2] ?? process.env.AJS_TEST_COPY, main: "index.js" }));
fs.writeFileSync(path.join(folder, "index.js"), "module.exports = {};");
`;

function writeModule(
  projectFolder: string,
  name: string,
  range: string,
  implementsInterface: boolean,
) {
  writeJson(path.join(projectFolder, name, "package.json"), {
    name,
    version: "1.0.0",
    main: "index.js",
    dependencies: { [INTERFACE]: range },
    antelopeJs: implementsInterface ? { implements: [INTERFACE] } : {},
  });
}

function localModule(
  folder: string,
  installCommand: string,
): AntelopeModuleConfig {
  return { source: { type: "local", path: folder, installCommand } };
}

function copyCommand(version: string) {
  return `node ../write-interface-copy.js ${version}`;
}

/**
 * `provider` installs copy 0.0.9 of the interface, except in environment `a`,
 * which installs 0.1.0: a copy `consumer` rejects. Environment `b` keeps the
 * base command, so the install of `b`, analyzed last, leaves 0.0.9 behind.
 */
async function writeProjectWithEnvironmentCommands(projectFolder: string) {
  await writeFile(
    path.join(projectFolder, "write-interface-copy.js"),
    WRITE_INTERFACE_COPY,
  );
  writeModule(projectFolder, "provider", ">=0.0.7 <1.0.0", true);
  writeModule(projectFolder, "consumer", ">=0.0.7 <0.1.0", false);
  const provider = (version: string) =>
    localModule("./provider", copyCommand(version));
  await common.writeConfig(projectFolder, {
    name: "proj",
    modules: {
      provider: provider("0.0.9"),
      consumer: localModule("./consumer", copyCommand("0.0.9")),
    },
    environments: { a: { modules: { provider: provider("0.1.0") } }, b: {} },
  });
}

/**
 * The same copies as {@link writeProjectWithEnvironmentCommands}, from one
 * command that reads a variable the configuration sets for each environment.
 */
async function writeProjectWithEnvironmentVariable(projectFolder: string) {
  await writeProjectWithEnvironmentCommands(projectFolder);
  const config: AntelopeConfig = {
    name: "proj",
    modules: {
      provider: localModule("./provider", "node ../write-interface-copy.js"),
      consumer: localModule("./consumer", copyCommand("0.0.9")),
    },
    environments: { a: {}, b: {} },
  };
  await writeFile(
    path.join(projectFolder, "antelope.config.ts"),
    `export default ({ env }) => {
  process.env.AJS_TEST_COPY = env === "a" ? "0.1.0" : "0.0.9";
  return ${JSON.stringify(config)};
};\n`,
  );
}

/**
 * `./consumer` links to a folder beside its dependencies, as pnpm lays a
 * package out. None of them has an entry `require` can load: `events` is named
 * like a builtin, `@types/ajs-only` holds only types, `ajs-import-only` exports
 * only an `import` condition, and `ajs-bin-only`, hoisted to the project, has
 * only a `bin`.
 */
async function writeLinkedModuleWithEntrylessDependencies(
  projectFolder: string,
) {
  const storeModules = path.join(projectFolder, "store", "node_modules");
  const consumerRealFolder = path.join(storeModules, "consumer");
  writeJson(path.join(storeModules, "events", "package.json"), {
    name: "events",
    version: "1.0.0",
    main: "events.js",
  });
  writeJson(path.join(storeModules, "@types", "ajs-only", "package.json"), {
    name: "@types/ajs-only",
    version: "1.0.0",
    main: "",
    types: "index.d.ts",
  });
  writeJson(path.join(storeModules, "ajs-import-only", "package.json"), {
    name: "ajs-import-only",
    version: "1.0.0",
    exports: { ".": { import: "./index.mjs" } },
  });
  writeJson(
    path.join(projectFolder, "node_modules", "ajs-bin-only", "package.json"),
    { name: "ajs-bin-only", version: "1.0.0", bin: { "ajs-bin": "cli.js" } },
  );
  writeJson(path.join(consumerRealFolder, "package.json"), {
    name: "consumer",
    version: "1.0.0",
    main: "index.js",
    dependencies: {
      events: "^1.0.0",
      "@types/ajs-only": "^1.0.0",
      "ajs-import-only": "^1.0.0",
      "ajs-bin-only": "^1.0.0",
    },
  });
  symlinkSync(consumerRealFolder, path.join(projectFolder, "consumer"), "dir");
  await common.writeConfig(projectFolder, {
    name: "proj",
    modules: { consumer: { source: { type: "local", path: "./consumer" } } },
  });
}

describe("project modules install behavior: runs a local module's install commands once", function () {
  this.timeout(30000);
  let projectFolder = "";
  let output: ReturnType<typeof stubTaskOutput>;

  beforeEach(() => {
    projectFolder = makeTempDir("ajs-install-local-");
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon.stub(gitOps, "loadManifestFromGit").resolves({
      interfaces: {},
      starredInterfaces: [],
      templates: [],
    });
    output = stubTaskOutput();
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(projectFolder);
  });

  it("checks the interface versions without installing the local module again", async () => {
    writeJson(path.join(projectFolder, "app", "package.json"), {
      name: "app",
      version: "1.0.0",
      main: "index.js",
    });
    await common.writeConfig(projectFolder, {
      name: "proj",
      modules: {
        app: localModule("./app", RUN_ONCE_COMMAND),
      },
    });

    await cmdInstall().parseAsync(["node", "test", "--project", projectFolder]);

    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline: "All interfaces are implemented",
    });
  });

  it("exits naming the module and the package when a required dependency is not installed", async () => {
    writeJson(path.join(projectFolder, "consumer", "package.json"), {
      name: "consumer",
      version: "1.0.0",
      main: "index.js",
      dependencies: { "ajs-uninstalled-interface": "^1.0.0" },
    });
    mkdirSync(
      path.join(
        projectFolder,
        "consumer",
        "node_modules",
        "ajs-uninstalled-interface",
      ),
      { recursive: true },
    );
    await common.writeConfig(projectFolder, {
      name: "proj",
      modules: { consumer: { source: { type: "local", path: "./consumer" } } },
    });

    const failure = await rejectionOf(
      cmdInstall().parseAsync(["node", "test", "--project", projectFolder]),
    );

    assert.ok(failure instanceof CliError);
    expect(failure.problem.reason).to.equal(
      "consumer requires ajs-uninstalled-interface, which is not installed",
    );
    expect(output.summary.called).to.equal(false);
  });

  it("counts a dependency installed when Node finds its package.json from the module's real folder, entry or not", async () => {
    await writeLinkedModuleWithEntrylessDependencies(projectFolder);

    await cmdInstall().parseAsync(["node", "test", "--project", projectFolder]);

    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline: "All interfaces are implemented",
    });
  });

  it("runs the commands once per environment, not again for the check, when every environment has the same ones", async () => {
    writeJson(path.join(projectFolder, "app", "package.json"), {
      name: "app",
      version: "1.0.0",
      main: "index.js",
    });
    await common.writeConfig(projectFolder, {
      name: "proj",
      modules: { app: localModule("./app", COUNT_RUN_COMMAND) },
      environments: { production: {} },
    });

    await cmdInstall().parseAsync(["node", "test", "--project", projectFolder]);

    expect(readText(path.join(projectFolder, "app", "runs"))).to.equal("11");
  });

  it("checks each environment against its own install when only a variable the configuration sets differs", async () => {
    sinon.stub(process, "env").value({ ...process.env });
    await writeProjectWithEnvironmentVariable(projectFolder);

    const failure = await rejectionOf(
      cmdInstall().parseAsync(["node", "test", "--project", projectFolder]),
    );

    assert.ok(failure instanceof InterfaceResolutionError);
    expect(
      failure.conflicts.rangeConflicts.map((conflict) => [
        conflict.moduleId,
        conflict.canonical.version,
      ]),
    ).to.deep.equal([["consumer", "0.1.0"]]);
  });

  it("checks each environment against what its own install commands install", async () => {
    await writeProjectWithEnvironmentCommands(projectFolder);

    const failure = await rejectionOf(
      cmdInstall().parseAsync(["node", "test", "--project", projectFolder]),
    );

    assert.ok(failure instanceof InterfaceResolutionError);
    expect(
      failure.conflicts.rangeConflicts.map((conflict) => [
        conflict.moduleId,
        conflict.canonical.version,
      ]),
    ).to.deep.equal([["consumer", "0.1.0"]]);
  });
});

describe("project modules install behavior: core manifest", function () {
  this.timeout(30000);
  let projectFolder = "";
  let output: ReturnType<typeof stubTaskOutput>;

  beforeEach(() => {
    projectFolder = makeTempDir("ajs-install-core-");
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon.stub(gitOps, "loadManifestFromGit").resolves({
      interfaces: {},
      starredInterfaces: [],
      templates: [],
    });
    output = stubTaskOutput();
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(projectFolder);
  });

  it("counts @antelopejs/interface-core as implemented by the core manifest", async () => {
    writeJson(path.join(projectFolder, "app", "package.json"), {
      name: "app",
      version: "1.0.0",
      main: "index.js",
      dependencies: { "@antelopejs/interface-core": "^0.5.0" },
    });
    writeJson(
      path.join(
        projectFolder,
        "app",
        "node_modules",
        "@antelopejs",
        "interface-core",
        "package.json",
      ),
      { name: "@antelopejs/interface-core", version: "0.5.6" },
    );
    await common.writeConfig(projectFolder, {
      name: "proj",
      modules: { app: { source: { type: "local", path: "./app" } } },
    });

    await cmdInstall().parseAsync(["node", "test", "--project", projectFolder]);

    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline: "All interfaces are implemented",
    });
  });
});
