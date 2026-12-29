export {};

interface LoadedSource {
  contents: string;
  loader: "js";
}

interface ResolveRequest {
  path: string;
  importer: string;
  /** Such as `import-statement`, `dynamic-import` or `require-call`. */
  kind?: string;
}

interface PluginBuilder {
  onLoad(
    constraints: { filter: RegExp },
    load: (file: { path: string }) => LoadedSource,
  ): void;
  /** Bun calls `resolve` for the packages a file imports from Bun 1.5 on. */
  onResolve(
    constraints: { filter: RegExp },
    resolve: (request: ResolveRequest) => undefined,
  ): void;
}

interface BunRuntime {
  main: string;
  plugin(plugin: { name: string; setup(build: PluginBuilder): void }): void;
  resolveSync(specifier: string, folder: string): string;
}

declare global {
  var Bun: BunRuntime | undefined;
}
