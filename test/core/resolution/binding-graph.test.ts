import { expect } from "chai";

import {
  DB,
  API,
  DEC,
  HTTP,
  DMS,
  resolve,
  providerOf,
  keyOf,
} from "../../helpers/binding-graphs";

function databasePriority(priority?: number): Record<string, number> {
  return priority === undefined ? {} : { [DB]: priority };
}

const exampleTree = (pins: Record<string, Record<string, string>> = {}) => ({
  rethink: { implements: [DB] },
  mongo: { implements: [DB] },
  module1: { implements: ["interface1"], uses: [DB], pins: pins.module1 },
  module2: { implements: ["interface2"], uses: [DB], pins: pins.module2 },
  businesslogic: {
    uses: ["interface1", "interface2"],
    pins: pins.businesslogic,
  },
});

const diamond = (
  top2Pins: Record<string, string>,
  mPins: Record<string, string> = {},
) => ({
  a: { implements: [DB] },
  b: { implements: [DB] },
  top1: { uses: ["iface-m"], pins: { [DB]: "b" } },
  top2: { uses: ["iface-m"], pins: top2Pins },
  m: { implements: ["iface-m"], uses: ["iface-n"], pins: mPins },
  n: { implements: ["iface-n"], uses: [DB] },
});

const dms = (dmsPins: Record<string, string>, mongoPriority?: number) => ({
  mongodb: {
    implements: [DB],
    exportPriority: databasePriority(mongoPriority),
  },
  "postgres-client": { implements: [DB] },
  api: { implements: [HTTP] },
  dms: { implements: [DMS], uses: [DB, API, DEC], pins: dmsPins },
  "dms-media": { uses: [DMS, DB] },
  "client-tables": {
    uses: [API, DEC, DMS],
    pins: { [DB]: "postgres-client" },
  },
});

describe("buildBindingGraph: instances", () => {
  it("gives a project with one provider per interface one instance per interface and no diagnostic", () => {
    const graph = resolve({
      mongodb: { implements: [DB] },
      api: { implements: [HTTP] },
      app: { uses: [DB, API] },
      other: { uses: [DB, DEC] },
    });

    expect([...graph.instances.keys()].sort()).to.deep.equal([
      "api@api",
      "data-api{api@api,database@mongodb,decorators{api@api,database@mongodb}}",
      "database@mongodb",
      "decorators{api@api,database@mongodb}",
    ]);
    expect(keyOf(graph, "other", DEC)).to.equal(keyOf(graph, "app", DEC));
    expect(graph.errors).to.deep.equal([]);
    expect(graph.warnings).to.deep.equal([]);
  });

  it("splits a self-hosted interface only where its bindings differ", () => {
    const graph = resolve(dms({ [DB]: "mongodb" }));

    expect(keyOf(graph, "client-tables", API)).to.equal(
      "data-api{api@api,database@postgres-client,decorators{api@api,database@postgres-client}}",
    );
    expect(keyOf(graph, "dms", API)).to.equal(
      "data-api{api@api,database@mongodb,decorators{api@api,database@mongodb}}",
    );
    expect(keyOf(graph, "client-tables", DMS)).to.equal("interface-dms@dms");
    expect(keyOf(graph, "client-tables", HTTP)).to.equal(
      keyOf(graph, "dms", HTTP),
    );
  });

  it("keys each connection entry, and a named entry in its connection's scope", () => {
    const graph = resolve({
      mongodb: { implements: [DB] },
      "postgres-client": { implements: [DB] },
      api: { implements: [HTTP] },
      sync: {
        uses: [DB, API],
        connections: {
          [DB]: [
            { source: "mongodb", id: "dms" },
            { source: "postgres-client", id: "client" },
          ],
          [API]: [{ id: "client" }],
        },
      },
    });
    const connections = graph.modules.get("sync")?.connectionKeys;

    expect(keyOf(graph, "sync", DB)).to.equal("database@mongodb");
    expect(connections?.get(DB)).to.deep.equal([
      "database@mongodb",
      "database@postgres-client",
    ]);
    expect(connections?.get(API)).to.deep.equal([
      "data-api{api@api,database@postgres-client,decorators{api@api,database@postgres-client}}",
    ]);
  });
});

describe("buildBindingGraph: disabled exports", () => {
  it("binds a disabled export's implementer to a private instance of its own and everyone else to the provider", () => {
    const graph = resolve({
      mongodb: { implements: [DB], disabled: [DB] },
      "mongodb-erp": { implements: [DB] },
      dms: { uses: [DB] },
    });

    expect(providerOf(graph, "mongodb", DB)).to.equal("mongodb");
    expect(providerOf(graph, "dms", DB)).to.equal("mongodb-erp");
    expect(graph.instances.get("database@mongodb")?.private).to.equal(true);
    expect(graph.instances.get("database@mongodb-erp")?.private).to.equal(
      undefined,
    );
    expect(graph.edges.get("dms")).to.deep.equal(new Set(["mongodb-erp"]));
  });

  it("refuses a pin to a module that disables the export", () => {
    const graph = resolve({
      mongodb: { implements: [DB], disabled: [DB] },
      dms: { uses: [DB], pins: { [DB]: "mongodb" } },
    });

    expect(graph.errors).to.have.length(1);
    expect(graph.errors[0]).to.include("dms").and.include("mongodb");
  });

  it("adds an instance bound to the defaults when every instance of an interface is private", () => {
    const graph = resolve({
      mongodb: { implements: [DB], disabled: [DB] },
      api: { implements: [HTTP] },
      decorators: { implements: [DEC], uses: [DB], disabled: [DEC] },
    });

    expect([...graph.instances.keys()].sort()).to.deep.equal([
      "api@api",
      "database@mongodb",
      "database{}",
      "decorators@decorators",
      "decorators{api@api,database{}}",
    ]);
  });

  it("marks an instance built on a private one private, and adds an unbound one in its place", () => {
    const graph = resolve({
      mongodb: { implements: [DB], uses: [DEC], disabled: [DB] },
      api: { implements: [HTTP] },
    });
    const instances = [...graph.instances.values()]
      .map(({ key, private: isPrivate }) =>
        isPrivate ? `${key} private` : key,
      )
      .sort();

    expect(instances).to.deep.equal([
      "api@api",
      "database@mongodb private",
      "database{}",
      "decorators{api@api,database@mongodb} private",
      "decorators{api@api,database{}}",
    ]);
  });

  it("adds no unbound instance for a disabled export on a dependency cycle", () => {
    const graph = resolve({
      m: { implements: ["cycle-a"], uses: ["cycle-a"], disabled: ["cycle-a"] },
    });

    expect([...graph.instances.keys()].sort()).to.deep.equal([
      "cycle-a@m",
      "cycle-b{cycle-a@m}",
    ]);
  });

  it("adds no unbound instance when a module already reaches a public one", () => {
    const graph = resolve({
      mongodb: { implements: [DB] },
      "mongodb-erp": { implements: [DB] },
      api: { implements: [HTTP] },
      decorators: { implements: [DEC], disabled: [DEC] },
      app: { uses: [DEC], pins: { [DB]: "mongodb-erp" } },
    });
    const decoratorInstances = [...graph.instances.values()]
      .filter(({ interfaceName }) => interfaceName === DEC)
      .map(({ key }) => key)
      .sort();

    expect(decoratorInstances).to.deep.equal([
      "decorators@decorators",
      "decorators{api@api,database@mongodb-erp}",
    ]);
  });
});

describe("buildBindingGraph: pin propagation", () => {
  it("carries a top-level module's pin into the providers below it", () => {
    const graph = resolve(exampleTree({ businesslogic: { [DB]: "rethink" } }));

    expect(providerOf(graph, "module1", DB)).to.equal("rethink");
    expect(providerOf(graph, "module2", DB)).to.equal("rethink");
    expect(graph.errors).to.deep.equal([]);
  });

  it("lets a module's own pin re-pin its subtree", () => {
    const graph = resolve(
      exampleTree({
        businesslogic: { [DB]: "rethink" },
        module2: { [DB]: "mongo" },
      }),
    );

    expect(providerOf(graph, "module1", DB)).to.equal("rethink");
    expect(providerOf(graph, "module2", DB)).to.equal("mongo");
  });

  it("does not treat implementing an interface as a pin for the modules below", () => {
    const graph = resolve({
      mongo: { implements: [DB], uses: ["logs"] },
      pg: { implements: [DB] },
      "log-store": { implements: ["logs"], uses: [DB] },
      app: { uses: [DB], pins: { [DB]: "pg" } },
      ops: { uses: [DB], pins: { [DB]: "mongo" } },
    });

    expect(providerOf(graph, "log-store", DB)).to.equal("mongo");
    expect(graph.modules.get("log-store")?.scope.get(DB)?.source).to.equal(
      "ops",
    );
  });

  it("carries a pin past a cycle whatever the modules in it are named", () => {
    const cycle = (consumer: string, pinning: string) =>
      resolve({
        mongo: { implements: [DB] },
        pg: { implements: [DB] },
        [consumer]: {
          implements: ["interface1"],
          uses: ["interface2", "iface-n", DB],
        },
        [pinning]: {
          implements: ["interface2"],
          uses: ["interface1"],
          pins: { [DB]: "pg" },
        },
        n: { implements: ["iface-n"], uses: [DB] },
      });

    for (const graph of [cycle("m2", "m1"), cycle("m1", "m2")]) {
      expect(graph.errors).to.deep.equal([]);
      expect(providerOf(graph, "n", DB)).to.equal("pg");
    }
  });

  it("settles a cycle by the modules that set a binding, not by every path that carries it", () => {
    const ring = Array.from({ length: 11 }, (_, index) => `ring-${10 + index}`);
    const graph = resolve({
      mongo: { implements: [DB] },
      pg: { implements: [DB] },
      hub: {
        implements: ["iface-hub"],
        uses: [DB, ...ring.map((id) => `iface-${id}`)],
      },
      ...Object.fromEntries(
        ring.map((id, index) => [
          id,
          {
            implements: [`iface-${id}`],
            uses: [`iface-${ring.at(index - 1)}`, "iface-hub"],
          },
        ]),
      ),
    });

    expect(graph.errors).to.deep.equal([]);
    expect(providerOf(graph, "hub", DB)).to.equal("mongo");
  });

  it("settles a long cycle whichever way its modules use each other", () => {
    const ring = Array.from({ length: 24 }, (_, index) => `ring-${10 + index}`);
    const settle = (step: number) =>
      resolve({
        mongo: { implements: [DB] },
        pg: { implements: [DB] },
        ...Object.fromEntries(
          ring.map((id, index) => [
            id,
            {
              implements: [`iface-${id}`],
              uses: [`iface-${ring.at((index + step) % ring.length)}`, DB],
            },
          ]),
        ),
        top: { uses: [`iface-${ring[0]}`], pins: { [DB]: "pg" } },
      });

    for (const graph of [settle(1), settle(-1)]) {
      expect(graph.errors).to.deep.equal([]);
      expect(ring.map((id) => providerOf(graph, id, DB))).to.deep.equal(
        ring.map(() => "pg"),
      );
    }
  });

  it("never carries a pin back up a cycle", () => {
    const graph = resolve({
      mongo: { implements: [DB] },
      pg: { implements: [DB] },
      a: { implements: ["i1"], uses: ["i2", DB] },
      b: { implements: ["i2"], uses: ["i1", DB] },
      top: { uses: ["i1"], pins: { [DB]: "pg" } },
    });

    expect(providerOf(graph, "a", DB)).to.equal("pg");
    expect(providerOf(graph, "b", DB)).to.equal("pg");
    expect(graph.errors).to.deep.equal([]);
    expect(graph.warnings).to.deep.equal([]);
  });
});

describe("buildBindingGraph: diamonds", () => {
  it("fails when two pins meet at a module that needs the interface, naming where they meet", () => {
    const graph = resolve(diamond({ [DB]: "a" }));

    expect(graph.errors).to.have.length(1);
    expect(graph.errors[0]).to.match(
      /^m is reached with two bindings for database: .*Pin database on m to choose\.$/,
    );
  });

  it("fails when a pin meets the default carried by an unpinned path", () => {
    const graph = resolve(diamond({}));

    expect(graph.errors).to.deep.equal([
      "m is reached with two bindings for database: top2 -> m uses the default 'a', top1 -> m pins 'b'. Pin database on m to choose.",
    ]);
  });

  it("accepts a pin equal to the default carried on the other path", () => {
    const graph = resolve({
      ...diamond({}),
      top1: { uses: ["iface-m"], pins: { [DB]: "a" } },
    });

    expect(graph.errors).to.deep.equal([]);
  });

  it("is settled by a pin on the module the error names", () => {
    const graph = resolve(diamond({}, { [DB]: "b" }));

    expect(graph.errors).to.deep.equal([]);
    expect(providerOf(graph, "n", DB)).to.equal("b");
  });

  it("ignores a diamond whose crossing module needs nothing of the interface", () => {
    const graph = resolve({
      a: { implements: [DB] },
      b: { implements: [DB] },
      top1: { uses: ["iface-m"], pins: { [DB]: "a" } },
      top2: { uses: ["iface-m"], pins: { [DB]: "b" } },
      m: { implements: ["iface-m"] },
    });

    expect(graph.errors).to.deep.equal([]);
  });

  it("fails when a consumer's pin would re-bind a shared provider other consumers reach by default", () => {
    const graph = resolve(dms({}));

    expect(graph.errors).to.deep.equal([
      "dms is reached with two bindings for database: dms-media -> dms uses the default 'mongodb', client-tables -> dms pins 'postgres-client'. Pin database on dms to choose.",
    ]);
  });
});

describe("buildBindingGraph: defaults", () => {
  const branch = (priorities: Record<string, number> = {}) => ({
    mongodb: {
      implements: [DB],
      exportPriority: databasePriority(priorities.mongodb),
    },
    shop: { implements: ["interface1"], uses: [DB] },
    app: { uses: ["interface1"] },
    "legacy-pg": {
      implements: [DB],
      exportPriority: databasePriority(priorities.legacy),
    },
    legacy: { uses: [DB], pins: { [DB]: "legacy-pg" } },
  });

  it("picks the sorted-first provider on a tie and warns, naming the top-level module to pin", () => {
    const graph = resolve(branch());

    expect(providerOf(graph, "shop", DB)).to.equal("legacy-pg");
    expect(graph.warnings).to.include(
      "shop resolves database to 'legacy-pg' by default (providers: legacy-pg, mongodb). Pin database on app.",
    );
  });

  it("picks the provider with the highest export priority without warning", () => {
    const graph = resolve(branch({ mongodb: 1 }));

    expect(providerOf(graph, "shop", DB)).to.equal("mongodb");
    expect(graph.warnings).to.deep.equal([]);
  });

  it("skips a provider marked with a negative priority", () => {
    const graph = resolve(branch({ legacy: -1 }));

    expect(providerOf(graph, "shop", DB)).to.equal("mongodb");
    expect(graph.warnings).to.deep.equal([]);
  });

  it("names the module itself to pin when no module stands above its cycle", () => {
    const graph = resolve({
      mongo: { implements: [DB] },
      pg: { implements: [DB] },
      a: { implements: ["interface1"], uses: ["interface2", DB] },
      b: { implements: ["interface2"], uses: ["interface1"] },
    });

    expect(graph.warnings).to.have.length(1);
    expect(graph.warnings[0]).to.match(/Pin database on a\b/);
  });

  it("warns on a tie at the top priority, listing each provider's priority", () => {
    const graph = resolve(branch({ mongodb: 1, legacy: 1 }));

    expect(graph.warnings).to.include(
      "shop resolves database to 'legacy-pg' by default (providers: legacy-pg [1], mongodb [1]). Pin database on app.",
    );
  });

  it("settles every unpinned consumer of the DMS case with one priority", () => {
    const graph = resolve(dms({ [DB]: "mongodb" }, 1));

    expect(providerOf(graph, "dms-media", DB)).to.equal("mongodb");
    expect(graph.errors).to.deep.equal([]);
    expect(graph.warnings).to.deep.equal([]);
  });
});

describe("buildBindingGraph: validation and unused pins", () => {
  it("fails when a module pins an interface it implements to another provider", () => {
    const graph = resolve({
      mongodb: { implements: [DB] },
      pg: { implements: [DB], pins: { [DB]: "mongodb" } },
    });

    expect(graph.errors).to.deep.equal([
      "Module 'pg' implements database but pins it to 'mongodb'.",
    ]);
  });

  it("warns about a pin that decides no binding", () => {
    const graph = resolve(diamond({ [DB]: "a" }, { [DB]: "b" }));

    expect(graph.warnings).to.include(
      "Module 'top2' pins database, but that pin decides no binding.",
    );
  });

  it("fails when a module imports interfaces that depend on each other and have no provider", () => {
    const graph = resolve({ m: { uses: ["cycle-b"] } });

    expect(graph.errors).to.deep.equal([
      "Module 'm' cannot import cycle-b: the interfaces cycle-b -> cycle-a -> cycle-b depend on each other and no module provides any of them.",
    ]);
  });

  it("fails when only a connection reaches interfaces that depend on each other and have no provider", () => {
    const graph = resolve({
      m: { connections: { "cycle-b": [{ id: "x" }] } },
    });

    expect(graph.errors).to.deep.equal([
      "Module 'm' cannot import cycle-b: the interfaces cycle-b -> cycle-a -> cycle-b depend on each other and no module provides any of them.",
    ]);
  });
});

describe("buildBindingGraph: modules loaded while others run", () => {
  const running = {
    dms: { [DB]: "mongodb" },
    "dms-media": { [DB]: "mongodb" },
  };

  it("refuses a module whose pin would re-bind a running module", () => {
    const graph = resolve(dms({}), running);

    expect(graph.errors).to.deep.equal([
      "Loading would re-bind running module dms: client-tables -> dms carries a pin of 'postgres-client' for database, and dms runs on 'mongodb'.",
    ]);
  });

  it("refuses a change that leaves a running module on a provider that no longer provides the interface", () => {
    const graph = resolve(
      {
        mongodb: {},
        pg: { implements: [DB] },
        user: { uses: [DB] },
      },
      { user: { [DB]: "mongodb" } },
    );

    expect(graph.errors).to.deep.equal([
      "Loading would leave running module user bound to 'mongodb', which no longer provides database.",
    ]);
  });

  it("loads a module whose pins agree with what runs", () => {
    const graph = resolve(dms({ [DB]: "mongodb" }), running);

    expect(graph.errors).to.deep.equal([]);
  });

  it("does not call a pin unused because the module it decided for is running", () => {
    const project = {
      mongo: { implements: [DB] },
      pg: { implements: [DB] },
      a: { implements: ["interface1"], uses: [DB] },
      top: { uses: ["interface1"], pins: { [DB]: "pg" } },
    };

    const graph = resolve(project, { a: { [DB]: "pg" }, top: { [DB]: "pg" } });

    expect(graph.warnings).to.deep.equal([]);
  });

  it("keeps running bindings when a new provider changes the default, and says the next startup differs", () => {
    const graph = resolve(
      {
        mongodb: { implements: [DB] },
        "legacy-pg": { implements: [DB] },
        shop: { implements: ["interface1"], uses: [DB] },
        app: { uses: ["interface1"] },
      },
      { shop: { [DB]: "mongodb" }, app: {} },
    );

    expect(graph.errors).to.deep.equal([]);
    expect(providerOf(graph, "shop", DB)).to.equal("mongodb");
    expect(graph.warnings).to.include(
      "shop keeps database on 'mongodb' while running; the next startup binds it to 'legacy-pg'.",
    );
  });
});
