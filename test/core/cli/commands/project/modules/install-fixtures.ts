import type {
  AntelopeConfig,
  AntelopeModuleConfig,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sinon from "sinon";

import {
  commonModule as common,
  gitOperationsModule as gitOps,
  commandsProjectModulesAddActionModule as projectModulesAddModule,
} from "../../../../../../src/cli";
import { interfaceRangesModule } from "../../../../../../src/core/build";
import { DownloaderRegistry } from "../../../../../../src/core/downloaders";
import {
  ModuleCache,
  ModuleManifest,
  type RelockBump,
} from "../../../../../../src/core/modules";
import {
  cliUiModule as cliUi,
  getProcessUi,
} from "../../../../../../src/core/output";
import {
  interfaceInfo,
  moduleManifest,
  stubLoadedConfig,
} from "../../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../../helpers/exit-code";

const ADDED_MOD_A = { added: ["modA"], skipped: [], failed: [] };

type RangeCheckStub = sinon.SinonStubbedMember<
  typeof interfaceRangesModule.checkProjectInterfaces
>;

export function stubTaskOutput() {
  return {
    message: sinon.stub(getProcessUi(), "message"),
    summary: sinon.stub(getProcessUi(), "summary"),
  };
}
export const MOD_A = {
  name: "modA",
  source: {
    type: "package",
    package: "modA",
    version: "1.0.0",
  } satisfies ModuleSourcePackage,
};
export const MOD_B = {
  name: "modB",
  source: {
    type: "package",
    package: "modB",
    version: "2.0.0",
  } satisfies ModuleSourcePackage,
};
export const RELOCK_AUTH_JWT: RelockBump = {
  kind: "relock",
  moduleId: "auth-jwt",
  packageName: "@antelopejs/interface-auth",
  current: "0.1.0",
  target: "0.1.1",
  requiredBy: ["backend"],
  required: true,
  source: {
    type: "package",
    package: "@antelopejs/auth-jwt",
    version: "1.0.4",
  },
};

function interfaceInfos(
  folders: string[],
  modules: gitOps.ModuleInterfaceInfo[],
): Record<string, gitOps.InterfaceInfo> {
  return Object.fromEntries(
    folders.map((folder) => [
      folder,
      interfaceInfo(folder, { description: "", modules }),
    ]),
  );
}

export function installFixture() {
  let tempModuleDir: string;

  const ifaceName = "test-iface";

  const ifaceName2 = "test-iface2";

  const prototypeIfaceName = "constructor";

  before(async () => {
    tempModuleDir = await mkdtemp(path.join(tmpdir(), "ajs-install-test-"));
    for (const name of [ifaceName, ifaceName2, prototypeIfaceName]) {
      const pkgDir = path.join(tempModuleDir, "node_modules", name);
      await mkdir(pkgDir, { recursive: true });
      await writeFile(
        path.join(pkgDir, "package.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          antelopeJs: { implements: [] },
        }),
      );
      await writeFile(path.join(pkgDir, "index.js"), "module.exports = {};");
    }
  });

  after(async () => {
    await rm(tempModuleDir, { recursive: true, force: true });
  });

  let rangeCheck: RangeCheckStub = sinon.stub();

  beforeEach(() => {
    rangeCheck = sinon
      .stub(interfaceRangesModule, "checkProjectInterfaces")
      .resolves({ unresolved: [], conflicts: [], bumps: [] });
  });

  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  function stubUnresolvedImport(
    modules: gitOps.ModuleInterfaceInfo[],
    imported = ifaceName,
    catalog: Record<string, string> = { [ifaceName]: "test-iface" },
    disabledExports: string[] = [],
    environments?: AntelopeConfig["environments"],
  ) {
    const appModules = {
      app: {
        source: { type: "package", package: "app", version: "1.0.0" },
        disabledExports,
      },
    } satisfies Record<string, AntelopeModuleConfig>;
    const config: AntelopeConfig = {
      name: "proj",
      modules: appModules,
      environments,
    };
    sinon.stub(common, "readConfig").resolves(config);
    sinon
      .stub(common, "readUserConfig")
      .resolves({ git: common.DEFAULT_GIT_REPO });
    sinon.stub(common, "displayNonDefaultGitWarning").returns();
    const catalogLoad = sinon.stub(gitOps, "loadManifestFromGit").resolves({
      interfaces: catalog,
      starredInterfaces: [],
      templates: [],
    });
    const configLoad = stubLoadedConfig({ modules: appModules });
    sinon.stub(ModuleCache.prototype, "load").resolves();
    const moduleLoad = sinon
      .stub(DownloaderRegistry.prototype, "load")
      .resolves([
        moduleManifest({
          manifest: { dependencies: { [imported]: "^1.0.0" } },
          implements: disabledExports,
          folder: tempModuleDir,
        }),
      ]);
    sinon
      .stub(DownloaderRegistry.prototype, "getLoaderIdentifier")
      .callsFake((source: any) => `pkg:${source.package}`);
    sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));
    const interfacesLoad = sinon
      .stub(gitOps, "loadInterfacesFromGit")
      .resolves(interfaceInfos(Object.values(catalog), modules));
    const output = stubTaskOutput();
    const infoStub = sinon.stub(cliUi, "info");
    const warningStub = sinon.stub(cliUi, "warning");
    const addStub = sinon
      .stub(projectModulesAddModule, "addModules")
      .resolves(ADDED_MOD_A);
    return {
      addStub,
      catalogLoad,
      configLoad,
      infoStub,
      interfacesLoad,
      moduleLoad,
      output,
      warningStub,
    };
  }
  return {
    get tempModuleDir() {
      return tempModuleDir;
    },
    get rangeCheck(): RangeCheckStub {
      return rangeCheck;
    },
    ifaceName,
    ifaceName2,
    prototypeIfaceName,
    stubUnresolvedImport,
  };
}

export function stubEnvironments(
  fixture: ReturnType<typeof installFixture>,
  environments: NonNullable<AntelopeConfig["environments"]> = {
    staging: {},
    prod: {},
  },
) {
  sinon.stub(common, "readConfig").resolves({
    name: "proj",
    environments,
    modules: {},
  });
  sinon
    .stub(common, "readUserConfig")
    .resolves({ git: common.DEFAULT_GIT_REPO });
  sinon.stub(common, "displayNonDefaultGitWarning").returns();
  const catalogLoad = sinon.stub(gitOps, "loadManifestFromGit").resolves({
    interfaces: {
      [fixture.ifaceName]: "test-iface",
      [fixture.ifaceName2]: "test-iface2",
    },
    starredInterfaces: [],
    templates: [],
  });
  const loadStub = stubLoadedConfig();
  sinon.stub(ModuleCache.prototype, "load").resolves();
  sinon.stub(ModuleManifest, "create").rejects(new Error("skip core"));
  const output = stubTaskOutput();
  sinon.stub(cliUi, "info");
  sinon.stub(cliUi, "warning");
  return { catalogLoad, loadStub, output };
}
