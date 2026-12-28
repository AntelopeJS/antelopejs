import { Logging } from "@antelopejs/interface-core/logging";
import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import { build, launchFromBuild, type ModuleManager } from "../../src";
import { readBuildArtifact } from "../../src/core/modules";
import { moduleFiles, writeFiles } from "../helpers/embedded-modules";
import type { JsonValue } from "../helpers/json";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";

const MODULE_SOURCE =
  "exports.construct = () => {}; exports.destroy = () => {};";

describe("a build of a project with an optional module that cannot run", function () {
  this.timeout(20000);
  let project: string;
  let manager: ModuleManager | undefined;
  let warn: sinon.SinonStub;

  function writeProject(optional: Record<string, JsonValue>): void {
    writeFiles(project, {
      ...moduleFiles("app", MODULE_SOURCE),
      ...moduleFiles("extra", MODULE_SOURCE),
      "antelope.config.ts": `export default ${JSON.stringify({
        name: "optional-module",
        modules: {
          app: { source: { type: "local", path: "./app" } },
          extra: { optional: true, ...optional },
        },
      })};`,
    });
  }

  beforeEach(() => {
    project = makeTempDir("ajs-optional-build-");
    warn = sinon.stub(Logging.Channel.prototype, "Warn");
    sinon.stub(Logging.Channel.prototype, "Error");
  });

  afterEach(async () => {
    sinon.restore();
    await manager?.stopAll();
    await manager?.destroyAll();
    manager = undefined;
    cleanupTempDir(project);
  });

  it("starts with the refreshed configuration, without the module it could not load", async () => {
    writeProject({ source: { type: "local", path: "./gone" } });
    await build(project);

    manager = await launchFromBuild(project, "default", {
      refreshConfig: true,
    });

    expect(manager.listModules()).to.include("app").and.not.include("extra");
    expect(warn.args.flat().join("\n")).to.include("Optional module extra");
  });

  it("succeeds when the module imports from a module that is not loaded", async () => {
    writeProject({
      source: { type: "local", path: "./extra" },
      importOverrides: { "@fixture/ping": "nope" },
    });

    await build(project);

    const { modules } = await readBuildArtifact(path.resolve(project));
    expect(Object.keys(modules)).to.have.members(["app", "extra"]);
    expect(warn.args.flat().join("\n")).to.include("Optional module extra");
  });
});
