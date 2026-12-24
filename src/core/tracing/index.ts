import { OtlpExporter } from "./otlp-exporter";
import { traceRequests } from "./tracer";

/**
 * Records a trace of each request the project serves and sends it to the OTLP/HTTP collector at
 * `endpoint`, such as `http://localhost:4318`.
 *
 * @returns a function that stops recording and sends the spans still waiting
 */
export function startTracing(
  endpoint: string,
  serviceName: string,
): () => Promise<void> {
  const exporter = new OtlpExporter(endpoint, serviceName);
  const stop = traceRequests((span) => {
    if (span.sampled) {
      exporter.add(span);
    }
  });
  return () => {
    stop();
    return exporter.close();
  };
}
