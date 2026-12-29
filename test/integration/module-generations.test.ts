import { RunWithResponsibleModule } from "@antelopejs/interface-core";
import {
  Events,
  GetModuleInfo,
  ListModules,
  LoadModule,
  ReloadModule,
  StartModule,
} from "@antelopejs/interface-core/modules";
import { DEV_REGISTRY_PATH } from "@antelopejs/interface-core/runtime";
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
import { cleanupTempDir, makeTempDir, readText } from "../helpers/temp";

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

  it("stops every generation that overlapping reloads and loads started", async () => {
    const runtime = project("app", moduleFiles("m", GENERATIONS));
    await runtime.start();
    await load("m");

    await Promise.all([ReloadModule("m"), ReloadModule("m"), load("m")]);
    await runtime.stop();

    const numbers = (event: string) =>
      log
        .filter((entry) => entry.startsWith(event))
        .map((entry) => entry.split(" ")[1]);
    expect(numbers("start")).to.have.length(4);
    expect(numbers("stop")).to.deep.equal(numbers("start"));
  });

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

  it("runs the fixed code of a module whose first load failed", async () => {
    const fail = `exports.construct = () => { throw new Error("typo"); };`;
    await project("app", moduleFiles("m", fail)).start();
    await assert.rejects(load("m"), /typo/);
    const fixed = `exports.construct = () => { ${LOG}.push("fixed"); };`;
    writeFiles(path.join(root, "app"), moduleFiles("m", fixed));

    await load("m");

    expect(log).to.deep.equal(["fixed"]);
  });

  it("shares the files its own interface imports with its new generation", async () => {
    const sources = {
      "interface/events.js": `const { EventProxy } = require("@antelopejs/interface-core");
exports.Created = new EventProxy();`,
      "interface/index.js": `const { InterfaceFunction } = require("@antelopejs/interface-core");
exports.Create = InterfaceFunction();
exports.Created = require("./events").Created;`,
      "impl.js": `const { Created } = require("./interface/events");
exports.Create = async () => { Created.emit("created"); };`,
      "index.js": `const { ImplementInterface } = require("@antelopejs/interface-core");
const { Create } = require("./interface");
const implementation = require("./impl");
exports.construct = () => { ImplementInterface({ Create }, implementation); };`,
    };
    const uses = { dependencies: { m: "^1.0.0" } };
    await project(
      "app",
      {
        "node_modules/m/package.json": {
          name: "m",
          version: "1.0.0",
          main: "index.js",
          antelopeJs: { implements: ["m"] },
        },
        ...Object.fromEntries(
          Object.entries(sources).map(([file, source]) => [
            `node_modules/m/${file}`,
            source,
          ]),
        ),
        ...moduleFiles(
          "listener",
          `const { Created } = require("m/interface");
exports.construct = () => { Created.register((event) => ${LOG}.push(event)); };`,
          uses,
        ),
        ...moduleFiles(
          "caller",
          `exports.start = () => require("m/interface").Create();`,
          uses,
        ),
      },
      { modules: { m: {}, listener: { path: "listener" } } },
    ).start();

    await ReloadModule("m");
    await load("caller");

    expect(log).to.deep.equal(["created"]);
  });
});

describe("a module whose lifecycle hook fails or lasts while it is replaced", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it("is replaced by a load though its stop throws", async () => {
    const source = `exports.stop = () => { throw new Error("stop"); };`;
    await project("app", moduleFiles("m", source)).start();
    await load("m");

    await load("m");

    expect((await GetModuleInfo("m")).status).to.equal("active");
  });

  it("runs again when a reload asked for during its start cannot destroy it", async () => {
    const source = `
exports.start = async () => { await new Promise((r) => setTimeout(r, 50)); ${LOG}.push("start"); };
exports.destroy = async () => { throw new Error("destroy"); };`;
    await project("app", moduleFiles("m", source)).start();
    await load("m", undefined, false);

    const started = StartModule("m");
    await assert.rejects(ReloadModule("m"));
    await started;

    expect(log).to.deep.equal(["start", "start"]);
    expect((await GetModuleInfo("m")).status).to.equal("active");
  });

  it("reports no started modules once the project is stopping", async () => {
    const slowStop = (ms: number) =>
      `exports.stop = () => new Promise((r) => setTimeout(r, ${ms}));`;
    const runtime = project(
      "app",
      {
        ...moduleFiles("m", slowStop(100)),
        ...moduleFiles("db", slowStop(200)),
      },
      { modules: { db: { path: "db" } } },
    );
    await runtime.start();
    await load("m");
    const onStarted = () => log.push("started");
    const onStopping = () => log.push("stopping");
    Events.ModulesStarted.register(onStarted);
    Events.ModulesStopping.register(onStopping);

    const reload = ReloadModule("m");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await Promise.allSettled([runtime.stop(), reload]);
    Events.ModulesStarted.unregister(onStarted);
    Events.ModulesStopping.unregister(onStopping);

    expect(log).to.include("stopping");
    expect(log.slice(log.indexOf("stopping"))).to.not.include("started");
  });
});

describe("a provider replaced while other modules use it", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it("fails with its own error, and lets other modules load, when its new configuration is wrong", async () => {
    await project(
      "app",
      {
        ...pingProvider("p", "p"),
        ...moduleFiles("c", "", USES_PING),
        ...moduleFiles("other", ""),
      },
      {
        modules: {
          p: { path: "p" },
          c: {
            path: "c",
            importOverrides: [{ interface: PING_INTERFACE, source: "p" }],
          },
        },
      },
    ).start();

    await assert.rejects(load("p", { fails: true }), /bad provider config/);

    expect(await load("other")).to.deep.equal(["other"]);
    expect(await load("p", {})).to.deep.equal(["p"]);
  });

  it("keeps running when its new version drops an interface that only a second connection uses", async () => {
    await project("app", {
      ...pingProvider("p", "p"),
      ...pingProvider("q", "q"),
      ...moduleFiles("c", "", USES_PING),
    }).start();
    await load("q");
    await load("p");
    await LoadModule(
      "c",
      {
        source: { type: "local", path: path.join(root, "app", "c") },
        connections: ["q", "p"].map((source) => ({
          interface: PING_INTERFACE,
          source,
          id: source,
        })),
      },
      true,
    );
    writeFiles(path.join(root, "app"), moduleFiles("p", ""));

    await assert.rejects(ReloadModule("p"), /routes '@fixture\/ping' to 'p'/);

    expect((await GetModuleInfo("p")).status).to.equal("active");
  });

  it("is destroyed after the consumer that calls it from its destroy when a launch fails", async () => {
    const consumer = `const ping = require("${PING_INTERFACE}");
exports.destroy = async () => { ${LOG}.push(await ping.Ping()); };`;
    const failing = `exports.construct = async () => { throw new Error("late"); };`;
    const runtime = project(
      "app",
      {
        ...moduleFiles("c", consumer, USES_PING),
        ...pingProvider("p", "flushed"),
        ...moduleFiles("z", failing),
      },
      {
        modules: { c: { path: "c" }, p: { path: "p" }, z: { path: "z" } },
      },
    );

    await assert.rejects(runtime.start());

    expect(log).to.deep.equal(["flushed"]);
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

  it("each announce their start and stop to their own modules and interfaces only", async () => {
    const listener = (name: string, listens: string) => `
const { Events } = require("@antelopejs/interface-core/modules");
Events.ModulesStarted.register(() => ${LOG}.push("${name} ${listens} started"));
Events.ModulesStopping.register(() => ${LOG}.push("${name} ${listens} stopping"));
`;
    const [first, second] = ["first", "second"].map((name) =>
      project(
        name,
        {
          "node_modules/@fixture/ping/index.js":
            listener(name, "interface") +
            PING_INTERFACE_FILES["node_modules/@fixture/ping/index.js"],
          ...pingProvider("p", name, listener(name, "module")),
        },
        { modules: { p: { path: "p" } }, uses: [PING_INTERFACE] },
      ),
    );
    const during = async (step: () => Promise<void>) => {
      log.length = 0;
      await step();
      return [...log].sort();
    };

    expect({
      firstStart: await during(() => first.start()),
      secondStart: await during(() => second.start()),
      firstStop: await during(() => first.stop()),
      secondStop: await during(() => second.stop()),
    }).to.deep.equal({
      firstStart: ["first interface started", "first module started"],
      secondStart: ["second interface started", "second module started"],
      firstStop: ["first interface stopping", "first module stopping"],
      secondStop: ["second interface stopping", "second module stopping"],
    });
  });

  describe("whose modules share an id", () => {
    const LOADER = `const { ImplementInterface } = require("@antelopejs/interface-core");
const { GetModuleInfo, ListModules, LoadModule } = require("@antelopejs/interface-core/modules");
exports.construct = ({ extra }) => {
  ImplementInterface(require("${PING_INTERFACE}"), {
    Ping: async () => {
      const source = { type: "local", path: __dirname + "/../" + extra };
      await LoadModule(extra, { source }, true);
      const { config } = await GetModuleInfo("p");
      return [config.extra, ...(await ListModules())].join();
    },
  });
};`;
    const start = async (extra: string) => {
      const runtime = project(
        extra,
        {
          ...moduleFiles("p", LOADER, {
            ...USES_PING,
            antelopeJs: { implements: [PING_INTERFACE] },
          }),
          ...moduleFiles(extra, ""),
        },
        {
          modules: { p: { path: "p", config: { extra } } },
          uses: [PING_INTERFACE],
        },
      );
      await runtime.start();
      return runtime;
    };
    const loaded = (runtime: AntelopeRuntime) => runtime.manager.listModules();

    it("answer the module functions through the runtime of the calling module", async () => {
      const first = await start("first");
      const second = await start("second");

      const answers = [
        await first.use(PING_INTERFACE).Ping(),
        await second.use(PING_INTERFACE).Ping(),
      ];

      expect(answers).to.deep.equal([
        ["first", ...loaded(first)].join(),
        ["second", ...loaded(second)].join(),
      ]);
      expect(loaded(first)).to.include("first").and.not.include("second");
      expect(loaded(second)).to.include("second").and.not.include("first");
    });

    it("answer work attributed to a module id through the runtime that holds it", async () => {
      const first = await start("first");
      await first.use(PING_INTERFACE).Ping();
      await start("second");

      const modules = await RunWithResponsibleModule("first", () =>
        ListModules(),
      );

      expect(modules).to.deep.equal(loaded(first));
    });

    it("answer the host through the last one started that still runs", async () => {
      const first = await start("first");
      const second = await start("second");
      const info = async () => (await GetModuleInfo("p")).config;
      expect(await info()).to.deep.equal({ extra: "second" });

      await second.stop();

      expect(await info()).to.deep.equal({ extra: "first" });
      expect(await ListModules()).to.deep.equal(loaded(first));
    });
  });
});

describe("two runtimes in one process, in development mode", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  const startBoth = async (answer: string) => {
    const module = `const { ImplementInterface } = require("@antelopejs/interface-core");
const { GetRuntimeInfo, RegisterDevServer } = require("@antelopejs/interface-core/runtime");
exports.construct = ({ name }) => {
  ImplementInterface(require("${PING_INTERFACE}"), { Ping: async () => ${answer} });
};`;
    const [first, second] = ["first", "second"].map((name) =>
      project(
        name,
        moduleFiles("p", module, {
          ...USES_PING,
          antelopeJs: { implements: [PING_INTERFACE] },
        }),
        {
          dev: true,
          modules: { p: { path: "p", config: { name } } },
          uses: [PING_INTERFACE],
        },
      ),
    );
    await first.start();
    await second.start();
    return [
      await first.use(PING_INTERFACE).Ping(),
      await second.use(PING_INTERFACE).Ping(),
    ];
  };

  it("report its own project to a module of each", async () => {
    const projects = await startBoth("(await GetRuntimeInfo()).projectPath");

    expect(projects).to.deep.equal([
      path.join(root, "first"),
      path.join(root, "second"),
    ]);
  });

  it("record the dev server of a module in its own project", async () => {
    await startBoth("RegisterDevServer(name, [])");

    const registry = (name: string) =>
      readText(path.join(root, name, DEV_REGISTRY_PATH));
    expect(registry("second"))
      .to.include('"second"')
      .and.not.include('"first"');
    expect(registry("first")).to.include('"first"').and.not.include('"second"');
  });
});
