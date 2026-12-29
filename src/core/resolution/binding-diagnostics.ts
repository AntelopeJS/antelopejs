const PATH_SEPARATOR = " -> ";

/** A binding that reached a module along one path of the module graph. */
export interface CarriedBinding {
  value: string;
  /** The pinning module, or undefined for the default carried by an unpinned path. */
  source?: string;
  /** Modules the binding went through, from where it was set to the receiving module. */
  path: readonly string[];
}

/**
 * The diamond a module closes when two of its paths carry different bindings
 * for one interface, described at the module where the paths first meet.
 */
export function describeDiamondAt(
  moduleId: string,
  interfaceName: string,
  first: CarriedBinding,
  second: CarriedBinding,
): string {
  const firstPath = [...first.path, moduleId];
  const secondPath = [...second.path, moduleId];
  const merge =
    firstPath.find(
      (node) =>
        secondPath.includes(node) &&
        node !== firstPath[0] &&
        node !== secondPath[0],
    ) ?? moduleId;
  const describeSide = (carried: CarriedBinding, path: string[]) => {
    const how = carried.source ? "pins" : "uses the default";
    return `${path.slice(0, path.indexOf(merge) + 1).join(PATH_SEPARATOR)} ${how} '${carried.value}'`;
  };
  return `${merge} is reached with two bindings for ${interfaceName}: ${describeSide(first, firstPath)}, ${describeSide(second, secondPath)}. Pin ${interfaceName} on ${merge} to choose.`;
}

/** A module loaded at runtime would change the binding of a running one. */
export function describeRunningRebind(
  moduleId: string,
  interfaceName: string,
  running: string,
  carried: CarriedBinding,
): string {
  const how = carried.source ? "a pin of" : "the default";
  return `Loading would re-bind running module ${moduleId}: ${[...carried.path, moduleId].join(PATH_SEPARATOR)} carries ${how} '${carried.value}' for ${interfaceName}, and ${moduleId} runs on '${running}'.`;
}

/** A module loaded at runtime would leave a running one bound to a provider that is gone. */
export function describeRunningProviderGone(
  moduleId: string,
  interfaceName: string,
  running: string,
): string {
  return `Loading would leave running module ${moduleId} bound to '${running}', which no longer provides ${interfaceName}.`;
}

export function describePinWithoutProvider(
  moduleId: string,
  interfaceName: string,
  pinned: string,
): string {
  return `Module '${moduleId}' pins ${interfaceName} to '${pinned}', which does not provide it.`;
}

export function describeImplementedPin(
  moduleId: string,
  interfaceName: string,
  pinned: string,
): string {
  return `Module '${moduleId}' implements ${interfaceName} but pins it to '${pinned}'.`;
}

export function describeUnprovidedCycle(
  moduleId: string,
  imported: string,
  cycle: readonly string[],
): string {
  return `Module '${moduleId}' cannot import ${imported}: the interfaces ${cycle.join(PATH_SEPARATOR)} depend on each other and no module provides any of them.`;
}

/** A module that resolved an interface by default among several providers. */
export interface AmbiguousDefault {
  moduleId: string;
  interfaceName: string;
  chosen: string;
  providers: readonly { id: string; priority: number }[];
  /** Top-level modules above the module, where one pin covers it. */
  pinTargets: readonly string[];
}

export function describeAmbiguousDefault(ambiguity: AmbiguousDefault): string {
  const { moduleId, interfaceName, chosen } = ambiguity;
  const listed = ambiguity.providers.map(({ id, priority }) =>
    priority === 0 ? id : `${id} [${priority}]`,
  );
  return `${moduleId} resolves ${interfaceName} to '${chosen}' by default (providers: ${listed.join(", ")}). Pin ${interfaceName} on ${ambiguity.pinTargets.join(" or ")}.`;
}

export function describeUnusedPin(
  moduleId: string,
  interfaceName: string,
): string {
  return `Module '${moduleId}' pins ${interfaceName}, but that pin decides no binding.`;
}

export function describeStartupDivergence(
  moduleId: string,
  interfaceName: string,
  running: string,
  fresh: string,
): string {
  return `${moduleId} keeps ${interfaceName} on '${running}' while running; the next startup binds it to '${fresh}'.`;
}

/**
 * Thrown when the configured pins cannot bind every module consistently: a
 * module reached through two paths that carry different bindings, a module
 * pinning an interface it implements, a cycle whose bindings never settle, a
 * module importing interfaces that depend on each other with no provider, or
 * a module loaded at runtime that would re-bind a running one.
 */
export class InterfaceBindingError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      [
        "Inconsistent interface bindings:",
        ...problems.map((problem) => `  - ${problem}`),
      ].join("\n"),
    );
    this.name = "InterfaceBindingError";
  }
}
