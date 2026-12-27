import type {
  AntelopeConfig,
  AntelopeModuleConfig,
  ImportOverride,
  ModuleSource,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import type { ConfigValue } from "../../types";
import type { ModuleEntryConfig } from "./module-entry";

import {
  cloneValue,
  isObject,
  isPlainObject,
  set,
  isBoolean,
  isNumber,
  isObjectOrNull,
  isString,
} from "../../utils";
import { isConfigVarKey } from "./config-vars";

/** A project configuration with its module shorthands expanded. */
export interface ProjectConfig extends Omit<AntelopeConfig, "modules"> {
  modules: Record<string, ExpandedModuleConfig>;
}

export interface ExpandedModuleConfig {
  source: ModuleSource;
  config: unknown;
  importOverrides: ImportOverride[];
  disabledExports: string[];
  exportPriority?: Record<string, number>;
  /** Loaded after the other modules, its failure logged and tolerated. */
  optional?: boolean;
}

/**
 * An expanded module entry whose `source` the configuration file left out.
 * An environment override can still set it, so the loader's check is what
 * refuses an entry that ends without one.
 */
export interface DraftModuleConfig extends Omit<
  ExpandedModuleConfig,
  "source"
> {
  source?: ModuleSource;
}

/** A project configuration whose expanded modules may lack a source. */
export interface DraftProjectConfig extends Omit<AntelopeConfig, "modules"> {
  modules: Record<string, DraftModuleConfig>;
}

/**
 * A copy of the `exportPriority` of module `name`.
 *
 * @throws Error if a priority is not an integer.
 */
export function readExportPriority(
  name: string,
  priorities: Record<string, number>,
) {
  for (const [interfaceName, priority] of Object.entries(priorities)) {
    if (!Number.isInteger(priority)) {
      throw new Error(
        `Module '${name}' gives '${interfaceName}' the export priority ${String(priority)}; priorities are integers.`,
      );
    }
  }
  return { ...priorities };
}

/**
 * The list form of a module entry's `importOverrides`: a map of interface
 * names to module names becomes one override per interface, and a missing
 * field an empty list.
 */
export function expandImportOverrides(
  importOverrides: AntelopeModuleConfig["importOverrides"],
): ImportOverride[] {
  if (!importOverrides) {
    return [];
  }
  if (Array.isArray(importOverrides)) {
    return importOverrides;
  }
  return Object.entries(importOverrides).map(([iface, src]) => ({
    interface: iface,
    source: src,
  }));
}

/** A configuration value that a template can reference. */
type ConfigLeaf = string | number | boolean;

/** Each `${key}` reference of a string. */
const TEMPLATE = /\$\{([^}]+)\}/g;

/** A string that is one `${key}` reference and nothing else. */
const PURE_TEMPLATE = /^\$\{([^}]+)\}$/;

/**
 * Reads the text an `envOverrides` variable gives the configuration path it
 * maps, or `undefined` to leave that path as configured.
 */
export type OverrideReader = (name: string, path: string) => string | undefined;

/** Reads every override from the process environment. */
export const readProcessEnv: OverrideReader = (name) => process.env[name];

export class ConfigParser {
  /**
   * Replaces `${key}` templates in every string of `config`. A pure template
   * takes the value it references with its type, or the object or list that a
   * string holds as JSON, so a leaf can change type: a caller checks the
   * fields it reads.
   */
  processTemplates(config: ConfigValue): ConfigValue {
    const flatValues = this.flattenConfig(config);
    return this.processObject(config, flatValues);
  }

  /**
   * Each string, number and boolean by its full path, and by its bare key too when it
   * is outside every list.
   */
  private flattenConfig(
    value: ConfigValue,
    prefix = "",
    result = new Map<string, ConfigLeaf>(),
    isInList = false,
  ): Map<string, ConfigLeaf> {
    if (!isObject(value) && !Array.isArray(value)) {
      return result;
    }
    const isListed = isInList || Array.isArray(value);
    const entries: [string, unknown][] = Object.entries(value);
    for (const [key, item] of entries) {
      const fullKey = prefix ? `${prefix}.${key}` : key;

      if (isString(item) || isNumber(item) || isBoolean(item)) {
        if (!isListed) {
          result.set(key, item);
        }
        result.set(fullKey, item);
      } else {
        this.flattenConfig(item, fullKey, result, isListed);
      }
    }

    return result;
  }

  private processObject(
    value: ConfigValue,
    values: Map<string, ConfigLeaf>,
  ): ConfigValue {
    if (isString(value)) {
      return this.resolveText(value, values, []);
    }

    if (Array.isArray(value)) {
      const items: unknown[] = value;
      return items.map((item) => this.processObject(item, values));
    }

    if (isPlainObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          this.processObject(item, values),
        ]),
      );
    }

    return value;
  }

  /**
   * `text` with its templates replaced, and those of the values they
   * reference. `resolving` lists the keys whose value is being resolved: a
   * reference to one of them leads back to itself and stays as written.
   */
  private resolveText(
    text: string,
    values: Map<string, ConfigLeaf>,
    resolving: readonly string[],
  ): ConfigValue {
    const isLiteral = (key: string) =>
      isConfigVarKey(key) || resolving.includes(key);
    const pureMatch = text.match(PURE_TEMPLATE);
    if (!pureMatch) {
      return text.replace(TEMPLATE, (token: string, key: string) => {
        if (isLiteral(key)) {
          return token;
        }
        const resolved = this.resolveText(
          String(values.get(key) ?? ""),
          values,
          [...resolving, key],
        );
        return isString(resolved) ? resolved : JSON.stringify(resolved);
      });
    }
    const key = pureMatch[1];
    const referenced = isLiteral(key) ? undefined : values.get(key);
    if (referenced === undefined) {
      return text;
    }
    if (!isString(referenced)) {
      return referenced;
    }
    const resolved = this.resolveText(referenced, values, [...resolving, key]);
    if (!isString(resolved)) {
      return resolved;
    }
    try {
      const parsed: unknown = JSON.parse(resolved);
      return isObjectOrNull(parsed) && parsed !== null ? parsed : resolved;
    } catch {
      return resolved;
    }
  }

  /**
   * Whether `path` goes into a value `config` holds as a pure template. Such a
   * path exists only once {@link processTemplates} has resolved the template,
   * so its override is set afterwards, as `ajs project start` does. The other
   * overrides are set before, so that templates read them.
   */
  goesIntoTemplate(config: DraftProjectConfig, path: string): boolean {
    let current: unknown = config;
    for (const key of path.split(".")) {
      if (isString(current)) {
        return PURE_TEMPLATE.test(current);
      }
      if (!Array.isArray(current) && !isPlainObject(current)) {
        return false;
      }
      current = Object.getOwnPropertyDescriptor(current, key)?.value;
    }
    return false;
  }

  /**
   * A copy of `config` with each overridden path set to the text `variables`
   * reads for it, as `readOverride` decodes it for that path. A path can
   * reach any field, so a caller checks the fields it reads.
   */
  applyEnvOverrides(
    config: DraftProjectConfig,
    overrides: Record<string, string | string[]>,
    readOverride: (path: string, text: string) => string | number | boolean = (
      _path,
      text,
    ) => text,
    variables: OverrideReader = readProcessEnv,
  ): ConfigValue {
    const result = cloneValue(config);

    for (const [envVar, paths] of Object.entries(overrides)) {
      const pathList = Array.isArray(paths) ? paths : [paths];
      for (const path of pathList) {
        const value = variables(envVar, path);
        if (value !== undefined) {
          set(result, path, readOverride(path, value));
        }
      }
    }

    return result;
  }

  expandModuleShorthand(
    modules: Record<string, string | AntelopeModuleConfig>,
  ) {
    const result: Record<string, DraftModuleConfig> = {};

    for (const [name, entry] of Object.entries(modules)) {
      const config: string | ModuleEntryConfig = entry;
      if (isObjectOrNull(config) && config.disabled) {
        continue;
      }
      if (isString(config)) {
        const source = {
          type: "package",
          package: name,
          version: config,
        } satisfies ModuleSourcePackage;
        result[name] = {
          source,
          config: {},
          importOverrides: [],
          disabledExports: [],
        };
      } else {
        let source = config.source;
        if (!source && config.version) {
          source = {
            type: "package",
            package: name,
            version: config.version,
          } satisfies ModuleSourcePackage;
        }

        const expanded: DraftModuleConfig = {
          source,
          config: config.config ?? {},
          importOverrides: expandImportOverrides(config.importOverrides),
          disabledExports: config.disabledExports ?? [],
        };
        result[name] = expanded;
        if (config.optional) {
          expanded.optional = true;
        }
        if (config.exportPriority) {
          expanded.exportPriority = readExportPriority(
            name,
            config.exportPriority,
          );
        }
      }
    }

    return result;
  }
}
