import { expect } from "chai";

import { commandsProjectModulesInstallCommand as cmdInstall } from "../../../../../../src/cli";
import { installFixture, MOD_A } from "./install-fixtures";

describe("project modules install behavior: warns when no modules are found for an unresolved import", () => {
  const fixture = installFixture();

  it("warns when no modules are found for an unresolved import", async () => {
    const { interfacesLoad, output, warningStub } =
      fixture.stubUnresolvedImport([]);
    interfacesLoad.resolves({});

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(warningStub.called).to.equal(true);
    expect(output.summary.firstCall.args[0]).to.deep.include({
      headline:
        "0 modules added to antelope.config.ts, 1 import still unresolved",
    });
  });

  it("adds a module for an interface whose only provider disables its export", async () => {
    const { addStub } = fixture.stubUnresolvedImport(
      [MOD_A],
      fixture.ifaceName,
      undefined,
      [fixture.ifaceName],
    );

    await cmdInstall().parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
    ]);

    expect(addStub.args.map(([modules]) => modules)).to.deep.equal([
      ["pkg:modA@1.0.0"],
    ]);
  });
});
