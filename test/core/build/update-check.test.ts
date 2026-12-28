import { expect } from "chai";
import { writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { build } from "../../../src/core/build";
import { commandModule as command } from "../../../src/core/output";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

const PROJECT = `export default {
  name: "update-check",
  cacheFolder: ".cache",
  modules: {
    "mod-a": {
      source: { type: "package", package: "mod-a", version: "1.0.0" },
      optional: true,
    },
  },
};
`;

describe("npm version check of a build", () => {
  const isTerminal = process.stderr.isTTY;
  let project: string;
  let lookup: sinon.SinonStub;

  beforeEach(() => {
    project = makeTempDir("antelopejs-build-update-check-");
    writeFileSync(path.join(project, "antelope.config.ts"), PROJECT);
    lookup = sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: "1.0.0\n", stderr: "" });
    sinon.stub(command, "ExecuteCMD").rejects(new Error("npm is offline"));
  });

  afterEach(() => {
    process.stderr.isTTY = isTerminal;
    sinon.restore();
    cleanupTempDir(project);
  });

  for (const { where, isTTY, CI, lookups } of [
    { where: "at a terminal", isTTY: true, CI: "", lookups: 1 },
    { where: "at a terminal in CI", isTTY: true, CI: "1", lookups: 0 },
    { where: "without a terminal", isTTY: false, CI: "", lookups: 0 },
  ]) {
    it(`${lookups > 0 ? "asks" : "does not ask"} npm ${where}`, async () => {
      process.stderr.isTTY = isTTY;
      sinon
        .stub(process, "env")
        .value({ ...process.env, CI, AJS_NO_UPDATE_CHECK: "" });

      await build(project, "default");

      expect(lookup.callCount).to.equal(lookups);
    });
  }
});
