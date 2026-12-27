export {};

interface LoadedSource {
  contents: string;
  loader: "js";
}

interface PluginBuilder {
  onLoad(
    constraints: { filter: RegExp },
    load: (file: { path: string }) => LoadedSource,
  ): void;
}

interface BunRuntime {
  main: string;
  plugin(plugin: { name: string; setup(build: PluginBuilder): void }): void;
}

declare global {
  var Bun: BunRuntime | undefined;
}
