import type { AntelopeModuleConfig } from "@antelopejs/interface-core/config";
import assert from "node:assert/strict";
import sinon from "sinon";

import type { InterfaceInfo, InterfaceManifest } from "../../../src/cli";
import {
  interfaceRangesModule,
  type ProjectInterfaceCheck,
} from "../../../src/core/build";
import {
  ConfigLoader,
  type ExpandedModuleConfig,
  type LoadedConfig,
} from "../../../src/core/config";
import {
  type BuildArtifact,
  ModuleManifest,
  type ModulePackageJson,
} from "../../../src/core/modules";
import { stripAnsi } from "../../../src/core/output";

export function messageLines(stub: sinon.SinonStub): string[] {
  return stub
    .getCalls()
    .map((call) => stripAnsi(`${call.args[0]} ${call.args[1]}`));
}

export function expectInstanceOf<T, E extends object>(
  value: T,
  constructor: abstract new (...args: never[]) => E,
): asserts value is T & E {
  assert(value instanceof constructor);
}

/**
 * Replaces the interface check modules commands run after resolving modules,
 * which loads every module of the project from disk.
 */
export function stubInterfaceCheck(
  result: ProjectInterfaceCheck = { unresolved: [], conflicts: [], bumps: [] },
) {
  return sinon
    .stub(interfaceRangesModule, "checkProjectInterfaces")
    .resolves(result);
}

export async function rejectionOf<T>(promise: Promise<T>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expectInstanceOf(error, Error);
    return error;
  }
  throw new Error("Expected the promise to reject");
}

export function loadedConfig(
  overrides: Partial<LoadedConfig> = {},
): LoadedConfig {
  return {
    name: "project",
    cacheFolder: ".antelope/cache",
    envOverrides: {},
    modules: {},
    ...overrides,
  };
}

function expandedModule(overrides: ModuleOverrides = {}): ExpandedModuleConfig {
  return {
    source: { type: "package" },
    config: {},
    importOverrides: [],
    disabledExports: [],
    ...overrides,
  };
}

type SourceConfig = NonNullable<AntelopeModuleConfig["source"]>;

type ModuleOverrides = Partial<Omit<ExpandedModuleConfig, "source">> & {
  source?: SourceConfig;
};

export function stubLoadedConfig(
  overrides: Partial<Omit<LoadedConfig, "modules">> & {
    modules?: Record<string, ModuleOverrides>;
  } = {},
) {
  const { modules = {}, ...rest } = overrides;
  return sinon.stub(ConfigLoader.prototype, "load").resolves(
    loadedConfig({
      ...rest,
      modules: Object.fromEntries(
        Object.entries(modules).map(([name, entry]) => [
          name,
          expandedModule(entry),
        ]),
      ),
    }),
  );
}

export function moduleManifest(
  overrides: Omit<Partial<ModuleManifest>, "manifest"> & {
    manifest?: Partial<ModulePackageJson>;
  } = {},
): ModuleManifest {
  const { manifest = {}, ...rest } = overrides;
  const stub: ModuleManifest = sinon.createStubInstance(ModuleManifest);
  return Object.assign(stub, {
    ...rest,
    manifest: { name: "module", version: "1.0.0", ...manifest },
  });
}

export function interfaceInfo(
  name: string,
  manifest: Partial<InterfaceManifest>,
): InterfaceInfo {
  return {
    name,
    manifest: { description: "", package: name, modules: [], ...manifest },
  };
}

export function buildArtifact(
  overrides: Partial<BuildArtifact> = {},
): BuildArtifact {
  return {
    version: "1",
    buildTime: "2026-01-01T00:00:00.000Z",
    configHash: "fixture",
    env: "default",
    config: {
      name: "project",
      cacheFolder: ".antelope/cache",
      projectFolder: "/tmp/project",
      envOverrides: {},
    },
    modules: {},
    ...overrides,
  };
}
