import eventLog, {
  type Log,
} from "@antelopejs/interface-core/logging/listener";
import { expect } from "chai";

import launch, { build, launchFromBuild } from "../../src";
import { moduleFiles, writeFiles } from "../helpers/embedded-modules";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";
import { getActiveShutdownManager } from "../../src/core/runtime";

const WARN_LEVEL = 30;

describe("a version an environment gives a module of a local source", () => {
  let root: string;
  let warnings: string[];
  const collect = (log: Log) => {
    if (log.levelId === WARN_LEVEL) {
      warnings.push(log.args.map(String).join(" "));
    }
  };
  const expected = [
    "Environment 'production' sets version '2.0.0' of module 'api', which is ignored: the module has a 'local' source, and only a 'package' source has a version. Remove the version, or give the module a 'package' source in that environment.",
  ];

  beforeEach(() => {
    root = makeTempDir("ajs-environment-version-");
    writeFiles(root, {
      ...moduleFiles("api", "exports.start = () => {};"),
      "antelope.config.ts": `export default {
  name: "app",
  modules: { api: { source: { type: "local", path: "./api" } } },
  environments: { production: { modules: { api: { version: "2.0.0" } } } },
};`,
    });
    warnings = [];
    eventLog.register(collect);
  });

  afterEach(async () => {
    eventLog.unregister(collect);
    await getActiveShutdownManager()?.shutdown();
    cleanupTempDir(root);
  });

  it("is reported once by a launch, which starts the module", async () => {
    const manager = await launch(root, "production");

    expect(warnings).to.deep.equal(expected);
    expect(manager.listModules()).to.include("api");
  });

  it("is reported once by a build, and by a start that refreshes it", async () => {
    await build(root, "production");
    expect(warnings).to.deep.equal(expected);

    warnings = [];
    await launchFromBuild(root, "production", { refreshConfig: true });
    expect(warnings).to.deep.equal(expected);
  });
});
