import type { ModuleSourcePackage } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import {
  checkOutdatedModules,
  warnOutdatedModules,
} from "../../src/core/modules";
import {
  cliUiModule as cliUi,
  commandModule as command,
} from "../../src/core/output";

const source: ModuleSourcePackage = {
  type: "package",
  package: "mod-a",
  version: "1.0.0",
};
const modules = {
  a: { source, config: {}, importOverrides: [], disabledExports: [] },
};

function stubLatestVersion(latest: string, env: NodeJS.ProcessEnv = {}) {
  sinon.stub(process, "env").value(env);
  return {
    npm: sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: `${latest}\n`, stderr: "" }),
    warn: sinon.stub(cliUi, "warning"),
  };
}

describe("version-checker warnOutdatedModules", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("warns when a module has a newer version", async () => {
    const { warn } = stubLatestVersion("2.0.0");

    await warnOutdatedModules(modules);

    expect(warn.calledOnce).to.equal(true);
    expect(warn.firstCall.args[0]).to.include("1 module(s)");
  });

  it("stays silent when every module is up to date", async () => {
    const { npm, warn } = stubLatestVersion("1.0.0");

    await warnOutdatedModules(modules);

    expect(npm.calledOnce).to.equal(true);
    expect(warn.called).to.equal(false);
  });

  for (const value of ["1", "yes"]) {
    it(`runs no npm process with AJS_NO_UPDATE_CHECK=${value}`, async () => {
      const { npm, warn } = stubLatestVersion("2.0.0", {
        AJS_NO_UPDATE_CHECK: value,
      });

      await warnOutdatedModules(modules);

      expect(npm.called).to.equal(false);
      expect(warn.called).to.equal(false);
    });
  }

  for (const value of ["", "0", "0 ", "false"]) {
    it(`still checks with AJS_NO_UPDATE_CHECK="${value}"`, async () => {
      const { warn } = stubLatestVersion("2.0.0", {
        AJS_NO_UPDATE_CHECK: value,
      });

      await warnOutdatedModules(modules);

      expect(warn.calledOnce).to.equal(true);
    });
  }

  it("keeps the lookup of `modules update` with AJS_NO_UPDATE_CHECK=1", async () => {
    stubLatestVersion("2.0.0", { AJS_NO_UPDATE_CHECK: "1" });

    expect(await checkOutdatedModules(modules)).to.deep.equal([
      { name: "a", current: "1.0.0", latest: "2.0.0" },
    ]);
  });
});
