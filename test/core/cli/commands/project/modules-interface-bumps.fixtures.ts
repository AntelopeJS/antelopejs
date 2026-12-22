import type {
  AntelopeConfig,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectModulesLocksModule as moduleLocks,
  commandsProjectModulesUpdateCommand as cmdUpdate,
  commonModule as common,
} from "../../../../../src/cli";
import type {
  DependencyBump,
  InterfaceBump,
  RangeBump,
  RelockBump,
} from "../../../../../src/core/modules";
import {
  commandModule as command,
  getProcessUi,
  stripAnsi,
} from "../../../../../src/core/output";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";
import { writeInterfacePackage } from "../../../module-manager.fixtures";
import { stubLoadedConfig } from "../../fixtures";

const DATABASE = "@antelopejs/interface-database";
export const DATA_API = "@antelopejs/interface-data-api";
export const MONGODB_SOURCE: ModuleSourcePackage = {
  type: "package",
  package: "@antelopejs/mongodb",
  version: "1.6.2",
};

export const RELOCK_MONGODB: RelockBump = {
  kind: "relock",
  moduleId: "mongodb",
  packageName: DATABASE,
  current: "0.3.0",
  target: "0.3.1",
  requiredBy: ["app@0.0.1"],
  required: true,
  source: MONGODB_SOURCE,
};

export function rangeBump(
  folder: string,
  required: boolean,
  overrides: Partial<RangeBump> = {},
): RangeBump {
  return {
    kind: "range",
    moduleId: "app",
    packageName: DATA_API,
    current: "0.1.8",
    target: "0.1.9",
    requiredBy: ["cms@0.6.6"],
    required,
    folder,
    from: "^0.1.8",
    ...overrides,
  };
}

export function dependencyBump(project: string): DependencyBump {
  return {
    kind: "dependency",
    moduleId: "file-storage-local",
    packageName: DATA_API,
    current: "0.1.8",
    target: "0.1.9",
    requiredBy: ["cms@0.6.6"],
    required: true,
    folder: path.join(
      project,
      "node_modules",
      "@antelopejs",
      "file-storage-local",
    ),
    dependency: "@antelopejs/file-storage-local",
    project,
  };
}

function manifestText(range: string): string {
  return `${JSON.stringify({ name: "app", dependencies: { [DATA_API]: range } }, null, "\t")}\n`;
}

/** Writes the project's package.json declaring `DATA_API` at `range`. */
export async function declareRange(project: string, range: string) {
  const manifest = {
    path: path.join(project, "package.json"),
    content: manifestText(range),
  };
  await writeFile(manifest.path, manifest.content);
  return manifest;
}

/** Stubs the install command so it leaves `version` of `DATA_API` installed. */
export function stubInstall(project: string, version: string) {
  return sinon.stub(command, "ExecuteCMD").callsFake(async () => {
    await writeInterfacePackage(
      path.join(project, "node_modules", DATA_API),
      DATA_API,
      version,
    );
    return { code: 0, stdout: "", stderr: "" };
  });
}

export function check(bumps: InterfaceBump[]) {
  return { unresolved: [], conflicts: [], bumps };
}

export function messageLines(stub: sinon.SinonStub): string[] {
  return stub.getCalls().flatMap((call) => {
    const details: unknown = call.args[2]?.details;
    return [
      stripAnsi(`${call.args[0]} ${call.args[1]}`),
      ...(Array.isArray(details) ? details.map(String) : []),
    ];
  });
}

/**
 * A project folder with one npm module that `modules update` finds up to
 * date, with the lock refresh and the output stubbed.
 */
export function useUpdateProject() {
  const env = {
    project: "",
    refresh: sinon.stub(),
    message: sinon.stub(),
    update(...flags: string[]) {
      return cmdUpdate().parseAsync([
        "node",
        "test",
        "--project",
        env.project,
        ...flags,
      ]);
    },
  };

  beforeEach(() => {
    env.project = makeTempDir("ajs-interface-bumps-");
    const config: AntelopeConfig = {
      name: "proj",
      modules: { mongodb: { source: MONGODB_SOURCE } },
    };
    sinon.stub(common, "readConfig").resolves(config);
    stubLoadedConfig({ modules: { mongodb: { source: MONGODB_SOURCE } } });
    sinon
      .stub(command, "ExecuteFile")
      .resolves({ code: 0, stdout: "1.6.2", stderr: "" });
    env.refresh = sinon.stub(moduleLocks, "refreshModuleLocks").resolves([]);
    sinon.stub(moduleLocks, "pruneModuleLocks").resolves([]);
    sinon.stub(getProcessUi(), "summary");
    env.message = sinon.stub(getProcessUi(), "message");
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(env.project);
  });
  return env;
}
