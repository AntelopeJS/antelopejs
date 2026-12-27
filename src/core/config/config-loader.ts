import type { AntelopeConfig } from "@antelopejs/interface-core/config";

import type { IFileSystem } from "../../types";
import {
  isFunction,
  isObject,
  isObjectOrNull,
  isParsedJson,
  isString,
  mergeDeep,
  type ParsedJson,
} from "../../utils";
import {
  assertLoadedConfig,
  decodeOverride,
  type LoadedConfig,
} from "./config-fields";
import {
  ConfigParser,
  type OverrideReader,
  readProcessEnv,
} from "./config-parser";
import {
  DEFAULT_CACHE_DIR,
  findConfigPath,
  getModuleConfigPath,
} from "./config-paths";
import * as tsConfigFile from "./ts-config-file";

export type { LoadedConfig } from "./config-fields";

/**
 * `config` with each version-string module that `environment` gives an object
 * for as an object too, so that merging keeps its version.
 */
function withMergeableModules(
  config: AntelopeConfig,
  environment: Partial<AntelopeConfig>,
): AntelopeConfig {
  const { modules } = config;
  const changes = new Map(Object.entries(environment.modules ?? {}));
  if (!modules) {
    return config;
  }
  return {
    ...config,
    modules: Object.fromEntries(
      Object.entries(modules).map(([name, entry]) => [
        name,
        isString(entry) && isObject(changes.get(name))
          ? { version: entry }
          : entry,
      ]),
    ),
  };
}

export class ConfigLoader {
  private parser = new ConfigParser();

  constructor(private fs: IFileSystem) {}

  /**
   * Resolves the project configuration for `environment`, with the
   * `envOverrides` it declares read through `variables`.
   */
  async load(
    projectFolder: string,
    environment?: string,
    configPath?: string,
    variables: OverrideReader = readProcessEnv,
  ): Promise<LoadedConfig> {
    const rawConfig = await this.loadConfigSource(
      projectFolder,
      environment,
      configPath,
    );

    let config = { ...rawConfig };
    const environmentConfig =
      environment &&
      rawConfig.environments &&
      Object.hasOwn(rawConfig.environments, environment)
        ? rawConfig.environments[environment]
        : undefined;
    if (environmentConfig) {
      config = mergeDeep(
        withMergeableModules(config, environmentConfig),
        environmentConfig,
      );
    }

    config.cacheFolder = config.cacheFolder ?? DEFAULT_CACHE_DIR;

    const modules = config.modules ?? {};
    const expandedModules = this.parser.expandModuleShorthand(modules);

    for (const moduleName of Object.keys(expandedModules)) {
      const moduleConfigPath = getModuleConfigPath(projectFolder, moduleName);
      if (await this.fs.exists(moduleConfigPath)) {
        const moduleConfig = await this.loadJsonFile(moduleConfigPath);
        const declared = expandedModules[moduleName].config;
        const target =
          isObjectOrNull(declared) || isFunction(declared)
            ? (declared ?? {})
            : Object.fromEntries(
                isString(declared) ? declared.split("").entries() : [],
              );
        expandedModules[moduleName].config = mergeDeep(target, moduleConfig);
      }
    }

    const envOverrides = config.envOverrides ?? {};
    const intoDisabledModule = (path: string) => {
      const [root, id] = path.split(".");
      return (
        root === "modules" &&
        Object.hasOwn(modules, id) &&
        !Object.hasOwn(expandedModules, id)
      );
    };
    const appliedOverrides = Object.fromEntries(
      Object.entries(envOverrides).map(([name, paths]) => [
        name,
        [paths].flat().filter((path) => {
          if (!intoDisabledModule(path)) {
            return true;
          }
          if (
            path.split(".")[2] === "disabled" &&
            variables(name, path) !== undefined
          ) {
            throw new Error(
              `Environment variable '${name}' overrides '${path}', but the environment cannot enable a disabled module. Remove 'disabled: true' from the configuration file.`,
            );
          }
          return false;
        }),
      ]),
    );
    const loaded = { ...config, modules: expandedModules };
    const intoTemplates = new Set(
      Object.values(appliedOverrides)
        .flat()
        .filter((path) => this.parser.goesIntoTemplate(loaded, path)),
    );
    const overridden = this.parser.applyEnvOverrides(
      loaded,
      appliedOverrides,
      decodeOverride,
      (name, path) =>
        intoTemplates.has(path) ? undefined : variables(name, path),
    );
    const fields = isObject(overridden) ? overridden : {};

    const processed = this.parser.processTemplates({
      name: fields.name,
      cacheFolder: fields.cacheFolder ?? DEFAULT_CACHE_DIR,
      modules: fields.modules,
      logging: fields.logging,
      envOverrides: envOverrides,
    });
    const resolved: unknown = isObject(processed)
      ? { ...processed, test: fields.test }
      : processed;
    assertLoadedConfig(resolved, {
      name: config.name,
      cacheFolder: config.cacheFolder,
      modules: expandedModules,
      logging: config.logging,
      envOverrides,
      test: config.test,
    });
    if (intoTemplates.size === 0) {
      return resolved;
    }

    const completed = this.parser.applyEnvOverrides(
      resolved,
      appliedOverrides,
      decodeOverride,
      (name, path) =>
        intoTemplates.has(path) ? variables(name, path) : undefined,
    );
    assertLoadedConfig(completed, resolved);

    return completed;
  }

  private async loadConfigSource(
    projectFolder: string,
    environment?: string,
    configPath?: string,
  ): Promise<AntelopeConfig> {
    const resolvedPath =
      configPath ?? (await findConfigPath(projectFolder, this.fs));
    return tsConfigFile.loadTsConfigFile(resolvedPath, environment, true);
  }

  /**
   * Reads a module's `antelope.<module>.json` file as the entries to merge
   * into its configuration. An object contributes its own keys, a string or an
   * array its index keys, and `null`, a number or a boolean nothing, as the
   * historic merge of the parsed value did.
   */
  private async loadJsonFile(
    filePath: string,
  ): Promise<Record<string, ParsedJson>> {
    const content = await this.fs.readFileString(filePath);
    const parsed: unknown = JSON.parse(content);
    if (!isParsedJson(parsed)) {
      return {};
    }
    if (isObject(parsed)) {
      return parsed;
    }
    if (isString(parsed)) {
      return Object.fromEntries(parsed.split("").entries());
    }
    if (Array.isArray(parsed)) {
      return Object.fromEntries(parsed.entries());
    }
    return {};
  }
}
