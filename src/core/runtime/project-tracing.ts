import { Logging } from "@antelopejs/interface-core/logging";
import path from "node:path";

import type { ShutdownManager } from "./shutdown/index";

const ENDPOINT_VARIABLE = "ANTELOPEJS_TRACING_ENDPOINT";
const SHUTDOWN_PRIORITY_TRACING = 25;

const Logger = new Logging.Channel("tracing");

/**
 * Traces the requests of the project when `ANTELOPEJS_TRACING_ENDPOINT` names an OTLP/HTTP
 * collector, and loads nothing otherwise. The tracing stops after the modules, so the spans of
 * their last requests are sent.
 */
export async function traceProjectRequests(
  projectFolder: string,
  shutdownManager: ShutdownManager,
): Promise<void> {
  const endpoint = process.env[ENDPOINT_VARIABLE];
  if (!endpoint) {
    return;
  }
  const { startTracing } = await import("../tracing");
  const serviceName =
    process.env.OTEL_SERVICE_NAME ?? path.basename(path.resolve(projectFolder));
  shutdownManager.register(
    startTracing(endpoint, serviceName),
    SHUTDOWN_PRIORITY_TRACING,
  );
  Logger.Info(`Sending the traces of ${serviceName} to ${endpoint}`);
}
