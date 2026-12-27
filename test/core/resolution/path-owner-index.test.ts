import { expect } from "chai";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  PathOwnerIndex,
  type PathOwnerRoot,
} from "../../../src/core/resolution";
import { clearPathResolutionCache } from "../../../src/utils";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

function createIndex(roots: PathOwnerRoot<string>[]) {
  let listCount = 0;
  const index = new PathOwnerIndex(() => {
    listCount += 1;
    return roots;
  });
  return { index, getListCount: () => listCount };
}

describe("PathOwnerIndex", () => {
  it("returns the owner of the longest containing root", () => {
    const { index } = createIndex([
      { root: "/modules", owner: "outer" },
      { root: "/modules/inner", owner: "inner" },
    ]);

    expect(index.findOwner("/modules/inner/index.js")).to.equal("inner");
    expect(index.findOwner("/modules/other/index.js")).to.equal("outer");
    expect(index.findOwner("/elsewhere/index.js")).to.equal(undefined);
  });

  it("keeps the first listed root when two roots have the same length", () => {
    const { index } = createIndex([
      { root: "/modules/a", owner: "first" },
      { root: "/modules/a", owner: "second" },
    ]);

    expect(index.findOwner("/modules/a/index.js")).to.equal("first");
  });

  it("returns the owner of an inner root when a longer link leads to the outer one", () => {
    const folder = makeTempDir();
    const inner = path.join(folder, "o", "inner");
    mkdirSync(inner, { recursive: true });
    writeFileSync(path.join(inner, "index.js"), "");
    const link = path.join(folder, "a-long-link-to-the-outer-root");
    symlinkSync(path.join(folder, "o"), link, "junction");
    const { index } = createIndex([
      { root: link, owner: "outer" },
      { root: inner, owner: "inner" },
    ]);

    const owners = [inner, path.join(link, "inner")].map((root) =>
      index.findOwner(path.join(root, "index.js")),
    );
    cleanupTempDir(folder);

    expect(owners).to.deep.equal(["inner", "inner"]);
  });

  it("respects path boundaries", () => {
    const { index } = createIndex([{ root: "/modules/mod-a", owner: "a" }]);

    expect(index.findOwner("/modules/mod-a2/index.js")).to.equal(undefined);
  });

  it("lists roots once and memoizes answers until invalidated", () => {
    const roots: PathOwnerRoot<string>[] = [{ root: "/modules", owner: "a" }];
    const { index, getListCount } = createIndex(roots);
    index.findOwner("/modules/one.js");
    index.findOwner("/modules/two.js");
    index.findOwner("/modules/one.js");
    expect(getListCount()).to.equal(1);

    roots.push({ root: "/modules/nested", owner: "b" });
    expect(index.findOwner("/modules/nested/one.js")).to.equal("a");

    index.invalidate();
    expect(index.findOwner("/modules/nested/one.js")).to.equal("b");
    expect(getListCount()).to.equal(2);
  });

  it("drops its answers when the realpath cache is cleared", () => {
    const { index, getListCount } = createIndex([
      { root: "/modules", owner: "a" },
    ]);
    index.findOwner("/modules/one.js");

    clearPathResolutionCache();
    index.findOwner("/modules/one.js");

    expect(getListCount()).to.equal(2);
  });
});
