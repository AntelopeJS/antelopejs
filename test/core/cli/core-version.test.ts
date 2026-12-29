import { expect } from "chai";
import fs from "node:fs";
import sinon from "sinon";

import packageJson from "../../../package.json";
import { getCoreVersion } from "../../../src/cli";

describe("Core version", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("reads the version of the core package.json", () => {
    expect(getCoreVersion()).to.equal(packageJson.version);
  });

  it("falls back when the package.json has no version", () => {
    sinon.stub(fs, "readFileSync").returns(JSON.stringify({}));

    expect(getCoreVersion()).to.equal("0.0.0");
  });

  it("falls back when the package.json version is not a string", () => {
    sinon.stub(fs, "readFileSync").returns(JSON.stringify({ version: 123 }));

    expect(getCoreVersion()).to.equal("0.0.0");
  });
});
