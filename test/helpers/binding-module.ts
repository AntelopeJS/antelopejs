import type { BindingModule } from "../../src/core/resolution";

export function bindingModule(
  id: string,
  spec: Partial<BindingModule>,
): [string, BindingModule] {
  return [
    id,
    {
      implements: spec.implements ?? [],
      uses: spec.uses ?? [],
      connections: spec.connections ?? new Map(),
      listedConnections: spec.listedConnections,
      exportPriority: new Map(),
    },
  ];
}
