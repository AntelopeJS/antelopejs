import { manifestFixture } from "../../helpers/module-fixtures";

import { expect } from "chai";
import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";

import { PathMapper } from "../../../src/core/modules";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

const manifest = manifestFixture({
  srcAliases: [{ alias: "@src", replace: "/mod/src" }],
  paths: [
    {
      key: "@lib/",
      values: ["/mod/src/lib"],
    },
  ],
});

describe("PathMapper", () => {
  it("should resolve aliases", () => {
    const mapper = new PathMapper(() => false);
    const result = mapper.resolve("@src/utils", manifest);

    expect(result).to.equal(path.join("/mod/src", "utils"));
  });

  it("should resolve alias without suffix", () => {
    const mapper = new PathMapper(() => false);
    const result = mapper.resolve("@src", manifest);

    expect(result).to.equal("/mod/src");
  });

  it("does not resolve aliases that only share a prefix", () => {
    const mapper = new PathMapper(() => false);

    const result = mapper.resolve("@src-extra/utils", manifest);

    expect(result).to.equal(undefined);
  });

  it("should resolve mapped paths when target exists", () => {
    const existing = new Set<string>([path.join("/mod/src/lib", "util.js")]);
    const mapper = new PathMapper((p) => existing.has(p));

    const result = mapper.resolve("@lib/util", manifest);

    expect(result).to.equal(path.join("/mod/src/lib", "util"));
  });

  it("should resolve index.js when present", () => {
    const existing = new Set<string>([
      path.join("/mod/src/lib", "util", "index.js"),
    ]);
    const mapper = new PathMapper((p) => existing.has(p));

    const result = mapper.resolve("@lib/util", manifest);

    expect(result).to.equal(path.join("/mod/src/lib", "util"));
  });

  it("should use the first matching value", () => {
    const mapper = new PathMapper((p) => p === path.join("/second", "util.js"));
    const custom = manifestFixture({
      paths: [{ key: "@lib/", values: ["/first", "/second"] }],
    });

    const result = mapper.resolve("@lib/util", custom);

    expect(result).to.equal(path.join("/second", "util"));
  });

  it("should return undefined when no mappings match", () => {
    const mapper = new PathMapper(() => false);
    const result = mapper.resolve("@missing/util", manifest);

    expect(result).to.equal(undefined);
  });

  it("should use default filesystem exists check", () => {
    const tempDir = makeTempDir();
    try {
      const libDir = path.join(tempDir, "src", "lib");
      mkdirSync(libDir, { recursive: true });
      writeFileSync(path.join(libDir, "util.js"), "// util");

      const mapper = new PathMapper();
      const result = mapper.resolve(
        "@lib/util",
        manifestFixture({
          paths: [{ key: "@lib/", values: [libDir] }],
        }),
      );

      expect(result).to.equal(path.join(libDir, "util"));
    } finally {
      cleanupTempDir(tempDir);
    }
  });

  it("returns undefined when mapping matches but files are missing", () => {
    const mapper = new PathMapper(() => false);
    const result = mapper.resolve(
      "@lib/missing",
      manifestFixture({
        paths: [{ key: "@lib/", values: ["/missing"] }],
      }),
    );

    expect(result).to.equal(undefined);
  });

  it("falls back when default exists check fails", () => {
    const mapper = new PathMapper();
    const result = mapper.resolve(
      "@lib/missing",
      manifestFixture({
        paths: [{ key: "@lib/", values: ["/nope"] }],
      }),
    );

    expect(result).to.equal(undefined);
  });
});

describe("PathMapper on a folder", () => {
  let folder: string;

  beforeEach(() => {
    folder = makeTempDir();
    mkdirSync(path.join(folder, "with-main"));
    mkdirSync(path.join(folder, "plain"));
    for (const file of ["data.json", "util.cjs", "with-main/package.json"]) {
      writeFileSync(path.join(folder, file), "{}");
    }
  });

  afterEach(() => {
    cleanupTempDir(folder);
  });

  for (const [request, label] of [
    ["data.json", "a file named with its extension"],
    ["util.cjs", "a file whose extension require never appends"],
    ["data", "a JSON file named without its extension"],
    ["with-main", "a folder that holds a package.json"],
  ]) {
    it(`resolves ${label}`, () => {
      const mapped = manifestFixture({
        paths: [{ key: "@/", values: [folder] }],
      });

      expect(new PathMapper().resolve(`@/${request}`, mapped)).to.equal(
        path.join(folder, request),
      );
    });
  }

  it("goes on to the next value after a folder that require cannot load", () => {
    const next = path.join(folder, "with-main");
    writeFileSync(path.join(next, "plain.js"), "");
    const mapped = manifestFixture({
      paths: [{ key: "@/", values: [folder, next] }],
    });

    expect(new PathMapper().resolve("@/plain", mapped)).to.equal(
      path.join(next, "plain"),
    );
  });
});
