import "@opentelemetry/auto-instrumentations-node/register";
import { trace } from "@opentelemetry/api";
import { tracingChannel } from "node:diagnostics_channel";

/** The SDK traces the request, `fetch` and the database client. Only the module knows the route. */
const requests = tracingChannel("antelopejs.http.request");

requests.start.subscribe(({ method, route }) => {
  if (route) {
    trace
      .getActiveSpan()
      ?.updateName(`${method} ${route.location}`)
      .setAttributes({
        "http.route": route.location,
        "code.function.name": `${route.controller}.${route.handler}`,
        "antelopejs.module": route.module,
      });
  }
});

requests.error.subscribe(({ error }) => {
  if (error instanceof Error) {
    trace.getActiveSpan()?.recordException(error);
  }
});
