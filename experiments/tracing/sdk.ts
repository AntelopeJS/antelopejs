import "@opentelemetry/auto-instrumentations-node/register";
import { trace } from "@opentelemetry/api";
import { tracingChannel } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";

interface HttpRequestMessage {
  readonly context: { readonly rawRequest: IncomingMessage };
  readonly route: string | undefined;
}

/**
 * The alternative to the core's own tracer: the official OpenTelemetry SDK, loaded with
 * `node --import ./sdk.ts`. It traces HTTP, `fetch` and the database client by itself, and only
 * lacks the route, which it reads from the module's channel.
 */
const requests = tracingChannel<HttpRequestMessage, HttpRequestMessage>(
  "antelopejs.http.request",
);

requests.subscribe({
  start({ context, route }) {
    const span = trace.getActiveSpan();
    if (span && route) {
      span.updateName(`${context.rawRequest.method} ${route}`);
      span.setAttribute("http.route", route);
    }
  },
  end() {},
  asyncStart() {},
  asyncEnd() {},
  error() {},
});
