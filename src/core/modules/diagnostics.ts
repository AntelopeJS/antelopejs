import { type TracingChannel, tracingChannel } from "node:diagnostics_channel";

/**
 * Payload published on every module lifecycle tracing channel.
 *
 * `moduleVersion` is whatever the module's package.json declared, which is not
 * validated on the way in: it is undefined for a module that declares no version.
 */
export interface ModuleDiagnosticsContext {
  moduleId: string;
  moduleVersion: string | undefined;
}

type ModuleTracingChannel = TracingChannel<
  ModuleDiagnosticsContext,
  ModuleDiagnosticsContext
>;

/** The five module lifecycle operations published as tracing channels. */
export interface ModuleDiagnosticsChannels {
  load: ModuleTracingChannel;
  construct: ModuleTracingChannel;
  start: ModuleTracingChannel;
  stop: ModuleTracingChannel;
  destroy: ModuleTracingChannel;
}

export function moduleDiagnosticsContext(
  moduleId: string,
  moduleVersion: string | undefined,
): ModuleDiagnosticsContext {
  return { moduleId, moduleVersion };
}

export const ModuleDiagnostics: ModuleDiagnosticsChannels = {
  load: tracingChannel("antelopejs.module.load"),
  construct: tracingChannel("antelopejs.module.construct"),
  start: tracingChannel("antelopejs.module.start"),
  stop: tracingChannel("antelopejs.module.stop"),
  destroy: tracingChannel("antelopejs.module.destroy"),
};
