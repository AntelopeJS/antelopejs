import type { ModuleSourcePackage } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import sinon from "sinon";

import type { ExpandedModuleConfig } from "../../src/core/config";
import { checkOutdatedModules } from "../../src/core/modules";
import {
  cliUiModule as cliUi,
  commandModule as command,
} from "../../src/core/output";

describe("version-checker concurrency", () => {
  beforeEach(() => {
    sinon.stub(cliUi, "info");
  });

  afterEach(() => {
    sinon.restore();
  });

  it("runs five lookups at once and still reports every outdated module", async () => {
    let running = 0;
    let mostRunning = 0;
    sinon
      .stub(command, "ExecuteFile")
      .callsFake(async (_executable: string, args: string[]) => {
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        await new Promise((resolve) => setImmediate(resolve));
        running -= 1;
        const latest = args.includes("mod-11") ? "2.0.0" : "1.0.0";
        return { code: 0, stdout: `${latest}\n`, stderr: "" };
      });
    const modules = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => {
        const source: ModuleSourcePackage = {
          type: "package",
          package: `mod-${index}`,
          version: "1.0.0",
        };
        const info: ExpandedModuleConfig = {
          source,
          config: {},
          importOverrides: [],
          disabledExports: [],
        };
        return [`mod-${index}`, info];
      }),
    );

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(mostRunning).to.equal(5);
    expect(result).to.deep.equal([
      { name: "mod-11", current: "1.0.0", latest: "2.0.0" },
    ]);
  });
});
