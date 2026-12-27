import {
  type BindingConnection,
  type BindingGraph,
  type BindingInterface,
  type BindingModule,
  buildBindingGraph,
} from "../../src/core/resolution";

export const DB = "database";
export const API = "data-api";
export const DEC = "decorators";
export const HTTP = "api";
export const DMS = "interface-dms";

interface ModuleSpec {
  implements?: string[];
  disabled?: string[];
  uses?: string[];
  pins?: Record<string, string>;
  connections?: Record<string, BindingConnection[]>;
  exportPriority?: Record<string, number>;
}

const INTERFACES = {
  [DB]: [],
  [HTTP]: [],
  [DEC]: [HTTP, DB],
  [API]: [HTTP, DB, DEC],
  [DMS]: [DB, DEC],
  interface1: [],
  interface2: [],
  "iface-m": [],
  "iface-n": [],
  logs: [],
  i1: [],
  i2: [],
  "cycle-a": ["cycle-b"],
  "cycle-b": ["cycle-a"],
} satisfies Record<string, string[]>;

function interfaces(): Map<string, BindingInterface> {
  return new Map(
    Object.entries(INTERFACES).map(([name, dependencies]) => [
      name,
      { name, dependencies },
    ]),
  );
}

function toConnections(spec: ModuleSpec): Map<string, BindingConnection[]> {
  const connections = new Map<string, BindingConnection[]>();
  for (const [name, source] of Object.entries(spec.pins ?? {})) {
    connections.set(name, [{ source }]);
  }
  for (const [name, entries] of Object.entries(spec.connections ?? {})) {
    connections.set(name, [...(connections.get(name) ?? []), ...entries]);
  }
  return connections;
}

function modules(
  specs: Record<string, ModuleSpec>,
): Map<string, BindingModule> {
  return new Map(
    Object.entries(specs).map(([id, spec]) => [
      id,
      {
        id,
        implements: spec.implements ?? [],
        disabledExports: new Set(spec.disabled),
        uses: spec.uses ?? [],
        connections: toConnections(spec),
        exportPriority: new Map(Object.entries(spec.exportPriority ?? {})),
      },
    ]),
  );
}

export function resolve(
  specs: ProjectSpec,
  running?: Record<string, Record<string, string>>,
): BindingGraph {
  return buildBindingGraph({
    interfaces: interfaces(),
    modules: modules(specs),
    running: running
      ? new Map(
          Object.entries(running).map(([id, bindings]) => [
            id,
            new Map(Object.entries(bindings)),
          ]),
        )
      : undefined,
  });
}

export function providerOf(
  graph: BindingGraph,
  moduleId: string,
  name: string,
) {
  return graph.modules.get(moduleId)?.scope.get(name)?.provider;
}

export function keyOf(graph: BindingGraph, moduleId: string, name: string) {
  return graph.modules.get(moduleId)?.keys.get(name);
}

type ProjectSpec = Record<string, ModuleSpec>;
