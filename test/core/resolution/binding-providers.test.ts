import { expect } from "chai";
import { execFileSync } from "node:child_process";
import path from "node:path";

import { COMPILE_ONCE } from "../../helpers/typescript-child";

const RESOLUTION = path.resolve(__dirname, "../../../src/core/resolution");

describe("the default provider of an interface", () => {
  it("is the same in every locale when providers tie", function () {
    this.timeout(20000);
    const script = `
const { ProviderTable } = require(${JSON.stringify(RESOLUTION)});
const provider = { implements: ["db"], exportPriority: new Map() };
const table = new ProviderTable(new Map([["mongo", provider], ["aa-db", provider]]));
process.stdout.write(table.defaultProvider("db"));`;
    const defaultIn = (locale: string) =>
      execFileSync(
        process.execPath,
        ["--require", COMPILE_ONCE, "--eval", script],
        { encoding: "utf8", env: { ...process.env, LC_ALL: locale } },
      );

    expect(defaultIn("da_DK.UTF-8")).to.equal("aa-db");
  });
});
