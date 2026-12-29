import type { ImportOverride } from "@antelopejs/interface-core/config";

import type { ExpandedModuleConfig } from "../config";
import type { ModuleConfig } from "../modules";
import type { ModuleOverrideMap } from "./runtime-types";

export function buildModuleOverrides(
  importOverrides?: ExpandedModuleConfig["importOverrides"],
): ModuleOverrideMap {
  const overrides: ModuleOverrideMap = new Map();
  if (!importOverrides) {
    return overrides;
  }

  importOverrides.forEach((override) => {
    const existing = overrides.get(override.interface) ?? [];
    existing.push({ module: override.source, id: override.id });
    overrides.set(override.interface, existing);
  });

  return overrides;
}

/** The inverse of {@link buildModuleOverrides}, grouped by interface. */
export function listModuleOverrides(
  overrides: ModuleOverrideMap = new Map(),
): ImportOverride[] {
  return [...overrides].flatMap(([interfaceName, refs]) =>
    refs.map(({ module, id }) => ({
      interface: interfaceName,
      ...(module !== undefined && { source: module }),
      ...(id !== undefined && { id }),
    })),
  );
}

export function toModuleConfig(
  moduleConfig: Partial<ExpandedModuleConfig>,
): ModuleConfig {
  return {
    config: moduleConfig.config,
    disabledExports: new Set<string>(moduleConfig.disabledExports ?? []),
    importOverrides: buildModuleOverrides(moduleConfig.importOverrides),
    exportPriority: new Map(Object.entries(moduleConfig.exportPriority ?? {})),
    optional: moduleConfig.optional,
  };
}
