import {
  Events,
  GetModuleInfo,
  LoadModule,
  ReloadModule,
  StartModule,
} from "@antelopejs/interface-core/modules";
import { expect } from "chai";
import assert from "node:assert/strict";
import path from "node:path";

import { type AntelopeRuntime, createRuntime } from "../../src";
import {
  moduleFiles,
  PING_INTERFACE,
  PING_INTERFACE_FILES,
  pingProvider,
  writeFiles,
} from "../helpers/embedded-modules";
import type { JsonValue } from "../helpers/json";
import { cleanupTempDir, makeTempDir } from "../helpers/temp";

interface PingInterface {
  Ping: () => Promise<string>;
}

declare module "../../src/core/embedded/types" {
  interface EmbeddedInterfaces {
    "@fixture/ping": PingInterface;
  }
}

const LOG_KEY = "__antelopeModuleGenerationsLog";
const LOG = `globalThis.${LOG_KEY}`;
const USES_PING = { dependencies: { [PING_INTERFACE]: "^1.0.0" } };

const GENERATIONS = `
const generation = (${LOG}.generations = (${LOG}.generations || 0) + 1);
exports.start = async () => { ${LOG}.push("start " + generation); };
exports.stop = async () => { ${LOG}.push("stop " + generation); };
`;

let root: string;
let log: string[];
let runtimes: AntelopeRuntime[];

function project(
  name: string,
  files: Record<string, JsonValue>,
  options: Partial<Parameters<typeof createRuntime>[0]> = {},
): AntelopeRuntime {
  const projectFolder = path.join(root, name);
  writeFiles(projectFolder, {
    "package.json": { name: "host", version: "1.0.0" },
    ...PING_INTERFACE_FILES,
    ...files,
  });
  const runtime = createRuntime({ projectFolder, ...options });
  runtimes.push(runtime);
  return runtime;
}

function load(name: string, config?: JsonValue, autostart = true) {
  const source = { type: "local", path: path.join(root, "app", name) } as const;
  return LoadModule(name, { source, config }, autostart);
}

function setUp(): void {
  root = makeTempDir("ajs-module-generations-");
  log = [];
  runtimes = [];
  Reflect.set(globalThis, LOG_KEY, log);
}

async function tearDown(): Promise<void> {
  await Promise.allSettled(runtimes.map((runtime) => runtime.stop()));
  Reflect.deleteProperty(globalThis, LOG_KEY);
  cleanupTempDir(root);
}

describe("a module replaced while the project runs", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it("reloads a module that the host configured", async () => {
    const versioned = (version: string) =>
      moduleFiles("m", `exports.start = () => { ${LOG}.push("${version}"); };`);
    await project("app", versioned("v1"), {
      modules: { m: { path: "m" } },
    }).start();
    writeFiles(path.join(root, "app"), versioned("v2"));

    await ReloadModule("m");

    expect(log).to.deep.equal(["v1", "v2"]);
  });
});

describe("two runtimes in one process", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it("each serve their own host calls", async () => {
    const [first, second] = ["first", "second"].map((name) =>
      project(name, pingProvider("p", name), {
        modules: { p: { path: "p" } },
        uses: [PING_INTERFACE],
      }),
    );
    const ping = (runtime: AntelopeRuntime) =>
      runtime.use(PING_INTERFACE).Ping();
    await first.start();
    await second.start();

    expect([await ping(first), await ping(second)]).to.deep.equal([
      "first",
      "second",
    ]);
  });
});
