import { expect } from "chai";
import { symlinkSync } from "node:fs";
import path from "node:path";

import type { JsonValue } from "../../helpers/json";
import {
  CORE_PACKAGE_NAME,
  evaluatePluginCompatibility,
  resolvePluginPackage,
} from "../../../src/cli";
import {
  createGlobalRootResolver,
  createPackageReader,
} from "../../helpers/cli-plugins";
import { cleanupTempDir, makeTempDir, writeJson } from "../../helpers/temp";
import {
  createShimReader,
  DMS_EXECUTABLE,
  DMS_PACKAGE_DIRECTORY,
  DMS_PACKAGE_NAME,
  GLOBAL_DMS,
  GLOBAL_ROOT,
  localExecutable,
  pluginPackageJson,
} from "../../helpers/official-plugin";

describe("Plugin package resolution", () => {
  it("skips package.json files that do not belong to the plugin", async () => {
    const reader = createPackageReader(
      {
        [path.join(DMS_PACKAGE_DIRECTORY, "dist", "package.json")]:
          JSON.stringify({ name: "dist-artifacts", version: "0.0.0" }),
        [path.join(DMS_PACKAGE_DIRECTORY, "package.json")]: pluginPackageJson({
          version: "3.1.0",
        }),
      },
      { [DMS_EXECUTABLE]: path.join(DMS_PACKAGE_DIRECTORY, "dist", "cli.js") },
    );

    const packageJson = await resolvePluginPackage(
      DMS_PACKAGE_NAME,
      GLOBAL_DMS,
      { reader },
    );

    expect(packageJson?.version).to.equal("3.1.0");
  });

  it("returns undefined when neither the binary nor the global root resolve", async () => {
    const packageJson = await resolvePluginPackage(
      DMS_PACKAGE_NAME,
      GLOBAL_DMS,
      {
        reader: createPackageReader({}),
        resolveGlobalRoot: createGlobalRootResolver(),
      },
    );

    expect(packageJson).to.equal(undefined);
  });

  it("stops walking at the filesystem root when no ancestor holds the plugin package", async () => {
    const visited: string[] = [];
    const startDir = path.resolve(path.sep, "a", "b", "c");
    const reader = {
      realpath: async (target: string) => target,
      readFile: async (target: string) => {
        visited.push(target);
        throw new Error("ENOENT");
      },
      readLinks: async () => [],
    };

    const packageJson = await resolvePluginPackage(
      DMS_PACKAGE_NAME,
      localExecutable(path.join(startDir, "ajs-dms")),
      { reader },
    );

    expect(packageJson).to.equal(undefined);
    expect(visited).to.include(
      path.join(path.parse(startDir).root, "package.json"),
    );
  });

  it("never falls back to the global root for a local binary", async () => {
    const packageJson = await resolvePluginPackage(
      DMS_PACKAGE_NAME,
      localExecutable("/project/node_modules/.bin/ajs-dms"),
      {
        reader: createShimReader({ version: "4.2.0" }),
        packageManager: "pnpm",
        resolveGlobalRoot: createGlobalRootResolver(GLOBAL_ROOT),
      },
    );

    expect(packageJson).to.equal(undefined);
  });

  it("falls back to the raw path when realpath fails", async () => {
    const reader = {
      realpath: async () => {
        throw new Error("ENOENT");
      },
      readFile: async (target: string) => {
        if (target === path.join("/usr/bin", "package.json")) {
          return pluginPackageJson({ version: "5.0.0" });
        }
        throw new Error("ENOENT");
      },
      readLinks: async () => [],
    };

    const packageJson = await resolvePluginPackage(
      DMS_PACKAGE_NAME,
      GLOBAL_DMS,
      { reader, resolveGlobalRoot: createGlobalRootResolver() },
    );

    expect(packageJson?.version).to.equal("5.0.0");
  });

  it("reads the plugin from the linked installation folder of pnpm 11 and later", async () => {
    const globalRoot = makeTempDir();
    const install = (folder: string, version: string) =>
      writeJson(
        path.join(
          globalRoot,
          folder,
          "node_modules",
          DMS_PACKAGE_NAME,
          "package.json",
        ),
        { name: DMS_PACKAGE_NAME, version },
      );
    install("1-leftover", "1.0.0");
    install("2-current", "2.0.0");
    symlinkSync(
      path.join(globalRoot, "2-current"),
      path.join(globalRoot, "hash"),
      "junction",
    );

    try {
      const packageJson = await resolvePluginPackage(
        DMS_PACKAGE_NAME,
        GLOBAL_DMS,
        {
          packageManager: "pnpm",
          resolveGlobalRoot: createGlobalRootResolver(globalRoot),
        },
      );

      expect(packageJson?.version).to.equal("2.0.0");
    } finally {
      cleanupTempDir(globalRoot);
    }
  });
});

function manifest(fields: Record<string, JsonValue>): string {
  return JSON.stringify({ name: DMS_PACKAGE_NAME, ...fields });
}

describe("Plugin package resolution of malformed documents", () => {
  async function resolveDocument(document: string) {
    return resolvePluginPackage(DMS_PACKAGE_NAME, GLOBAL_DMS, {
      reader: createPackageReader(
        {
          [path.join(DMS_PACKAGE_DIRECTORY, "package.json")]: document,
        },
        {
          [DMS_EXECUTABLE]: path.join(DMS_PACKAGE_DIRECTORY, "dist", "cli.js"),
        },
      ),
      resolveGlobalRoot: createGlobalRootResolver(),
    });
  }

  it("keeps the package and drops a version that is not a string", async () => {
    const packageJson = await resolveDocument(manifest({ version: 4 }));

    expect(packageJson?.name).to.equal(DMS_PACKAGE_NAME);
    expect(packageJson?.version).to.equal(undefined);
  });

  it("still blocks an incompatible plugin whose version is not a string", async () => {
    const packageJson = await resolveDocument(
      manifest({
        version: 4,
        peerDependencies: { [CORE_PACKAGE_NAME]: "^99.0.0" },
      }),
    );

    expect(evaluatePluginCompatibility(packageJson, "1.5.1")).to.include({
      status: "incompatible",
      requiredRange: "^99.0.0",
    });
  });

  it("drops peer ranges that are not strings when they are not the core's", async () => {
    const packageJson = await resolveDocument(
      manifest({
        peerDependencies: { react: 18, [CORE_PACKAGE_NAME]: "^99.0.0" },
      }),
    );

    expect(packageJson?.peerDependencies).to.deep.equal({
      [CORE_PACKAGE_NAME]: "^99.0.0",
    });
  });

  it("reads peerDependencies holding null as absent", async () => {
    const packageJson = await resolveDocument(
      manifest({ peerDependencies: null }),
    );

    expect(evaluatePluginCompatibility(packageJson, "1.5.1")).to.deep.equal({
      status: "compatible",
    });
  });

  it("treats a package.json whose core peer range is not a string as unreadable", async () => {
    const packageJson = await resolveDocument(
      manifest({ peerDependencies: { [CORE_PACKAGE_NAME]: 1 } }),
    );

    expect(packageJson).to.equal(undefined);
  });

  it("does not take a package.json whose name is not a string for the plugin", async () => {
    const packageJson = await resolveDocument(JSON.stringify({ name: 7 }));

    expect(packageJson).to.equal(undefined);
  });
});
