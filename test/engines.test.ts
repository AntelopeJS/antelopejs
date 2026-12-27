import { expect } from "chai";
import { satisfies } from "semver";

import packageJson from "../package.json";

/** The ecosystem's floor is Node 24. */
const ADMITTED = ["24.0.0", "24.22.2", "25.0.0"];
const REFUSED = ["22.12.0", "22.22.0", "23.0.0", "23.11.1"];

describe("package.json engines.node", () => {
  const range = packageJson.engines.node;

  for (const version of ADMITTED) {
    it(`admits Node ${version}`, () => {
      expect(satisfies(version, range)).to.equal(true);
    });
  }

  for (const version of REFUSED) {
    it(`refuses Node ${version}`, () => {
      expect(satisfies(version, range)).to.equal(false);
    });
  }
});
