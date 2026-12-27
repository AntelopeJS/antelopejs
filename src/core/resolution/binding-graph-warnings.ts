import {
  describeAmbiguousDefault,
  describeStartupDivergence,
  describeUnusedPin,
} from "./binding-diagnostics";
import type { BindingGraph, InterfaceBinding } from "./binding-graph-types";
import type { ProviderTable } from "./binding-providers";

/** What the warnings read from a finished resolution. */
export interface BindingWarningView {
  moduleIds: readonly string[];
  scopes: ReadonlyMap<string, ReadonlyMap<string, InterfaceBinding>>;
  edges: ReadonlyMap<string, ReadonlySet<string>>;
  pins: ReadonlyMap<string, ReadonlyMap<string, string>>;
  providers: ProviderTable;
}

/**
 * The modules to pin for `moduleId`: the ones no module uses above it, or
 * itself when only a cycle leads to it.
 */
function pinTargets(view: BindingWarningView, moduleId: string): string[] {
  const roots = new Set<string>();
  const seen = new Set<string>();
  const climb = (id: string) => {
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    const parents = view.moduleIds.filter((parent) =>
      view.edges.get(parent)?.has(id),
    );
    if (parents.length === 0) {
      roots.add(id);
    }
    parents.forEach(climb);
  };
  climb(moduleId);
  return roots.size > 0 ? [...roots].sort() : [moduleId];
}

function ambiguousDefault(
  view: BindingWarningView,
  interfaceName: string,
  binding: InterfaceBinding,
): string | undefined {
  const ambiguous =
    binding.reason === "default" &&
    view.providers.providersOf(interfaceName).length > 1 &&
    view.providers.defaultCandidates(interfaceName).length > 1;
  return ambiguous ? view.providers.defaultProvider(interfaceName) : undefined;
}

function ambiguityWarning(
  view: BindingWarningView,
  moduleId: string,
  interfaceName: string,
  chosen: string,
): string {
  const providers = view.providers.providersOf(interfaceName);
  return describeAmbiguousDefault({
    moduleId,
    interfaceName,
    chosen,
    providers,
    priorities: new Map(
      providers.map((provider) => [
        provider,
        view.providers.priorityOf(provider, interfaceName),
      ]),
    ),
    pinTargets: pinTargets(view, moduleId),
  });
}

/** Modules bound to a default that ties with another provider. */
export function collectAmbiguityWarnings(view: BindingWarningView): string[] {
  return [...view.scopes].flatMap(([moduleId, scope]) =>
    [...scope].flatMap(([interfaceName, binding]) => {
      const chosen = ambiguousDefault(view, interfaceName, binding);
      return chosen === undefined
        ? []
        : [ambiguityWarning(view, moduleId, interfaceName, chosen)];
    }),
  );
}

function hasEffect(
  view: BindingWarningView,
  source: string,
  interfaceName: string,
): boolean {
  return [...view.scopes].some(([moduleId, scope]) => {
    const binding = scope.get(interfaceName);
    return moduleId === source
      ? binding?.reason === "pin"
      : binding?.reason === "carried" && binding.source === source;
  });
}

/** Pins that decide no binding. */
export function collectUnusedPins(view: BindingWarningView): string[] {
  return view.moduleIds.flatMap((id) =>
    [...(view.pins.get(id)?.keys() ?? [])]
      .filter((interfaceName) => !hasEffect(view, id, interfaceName))
      .map((interfaceName) => describeUnusedPin(id, interfaceName)),
  );
}

/** Running bindings a fresh startup would bind differently. */
export function collectStartupDivergence(
  running: ReadonlyMap<string, ReadonlyMap<string, string>>,
  fresh: BindingGraph,
): string[] {
  return [...running].flatMap(([moduleId, bindings]) =>
    [...bindings].flatMap(([interfaceName, provider]) => {
      const next = fresh.modules.get(moduleId)?.scope.get(interfaceName);
      return next?.provider && next.provider !== provider
        ? [
            describeStartupDivergence(
              moduleId,
              interfaceName,
              provider,
              next.provider,
            ),
          ]
        : [];
    }),
  );
}
