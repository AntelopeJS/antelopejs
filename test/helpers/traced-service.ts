import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import http from "node:http";

import { isNumber, isObject, isString } from "../../src/utils";
import type { JsonValue } from "./json";

const HOST = "127.0.0.1";

interface ReceivedAttribute {
  key: string;
  value: { stringValue?: string; intValue?: number };
}

/** A span as the collector reads it from the project's OTLP request. */
export interface ReceivedSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: ReceivedAttribute[];
  status?: { code: number; message: string };
}

type RequestHandler = (response: http.ServerResponse) => Promise<void>;

const requests = tracingChannel<object>("antelopejs.http.request");
const statements = tracingChannel<object>("antelopejs.database.statement");

function isAttribute(value: unknown): value is ReceivedAttribute {
  return (
    isObject(value) &&
    isString(value.key) &&
    isObject(value.value) &&
    (isString(value.value.stringValue) || isNumber(value.value.intValue))
  );
}

function isStatus(value: unknown): value is ReceivedSpan["status"] {
  return (
    value === undefined ||
    (isObject(value) && isNumber(value.code) && isString(value.message))
  );
}

function isReceivedSpan<V>(value: V): value is V & ReceivedSpan {
  return (
    isObject(value) &&
    isString(value.traceId) &&
    isString(value.spanId) &&
    (value.parentSpanId === undefined || isString(value.parentSpanId)) &&
    isString(value.name) &&
    isNumber(value.kind) &&
    isString(value.startTimeUnixNano) &&
    isString(value.endTimeUnixNano) &&
    Array.isArray(value.attributes) &&
    value.attributes.every(isAttribute) &&
    isStatus(value.status)
  );
}

export function attributesOf(span: ReceivedSpan) {
  return Object.fromEntries(
    span.attributes.map(({ key, value }) => [
      key,
      value.stringValue ?? value.intValue,
    ]),
  );
}

export function sendStatement(text: string): Promise<void> {
  return statements.tracePromise(async () => {}, { system: "postgres", text });
}

export function isTraced(): boolean {
  return requests.hasSubscribers || statements.hasSubscribers;
}

/**
 * A service that publishes the requests it serves the way an API module does, a second one it can
 * call, and the collector its spans are sent to.
 */
export class TracedService {
  readonly received: ReceivedSpan[] = [];
  readonly collectorHeaders: http.IncomingHttpHeaders[] = [];
  /** The `traceparent` of each request the second service got. */
  readonly forwarded: (string | undefined)[] = [];
  handler: RequestHandler = async (response) => void response.end();
  failure: Error | undefined;

  private readonly collector = http.createServer((request, response) => {
    this.collectorHeaders.push(request.headers);
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      JSON.parse(body, (_key, value: JsonValue) => {
        if (isReceivedSpan(value)) {
          this.received.push(value);
        }
        return value;
      });
      response.end("{}");
    });
  });

  private readonly downstream = http.createServer((request, response) => {
    this.forwarded.push(request.headers.traceparent?.toString());
    response.end("ok");
  });

  private readonly service = http.createServer((rawRequest, rawResponse) => {
    const url = new URL(rawRequest.url ?? "", `http://${HOST}`);
    const context = { rawRequest, rawResponse, url, error: this.failure };
    requests.traceSync(() => void this.handler(rawResponse), {
      context,
      route: "/orders/:id",
    });
  });

  get collectorOrigin(): string {
    return this.originOf(this.collector);
  }

  get downstreamOrigin(): string {
    return this.originOf(this.downstream);
  }

  get requestUrl(): string {
    return `${this.originOf(this.service)}/orders/7`;
  }

  async start(): Promise<void> {
    for (const server of this.servers) {
      server.listen(0, HOST);
      await once(server, "listening");
    }
  }

  stop(): void {
    for (const server of this.servers) {
      server.closeAllConnections();
      server.close();
    }
  }

  private get servers(): http.Server[] {
    return [this.collector, this.downstream, this.service];
  }

  private originOf(server: http.Server): string {
    const address = server.address();
    if (!isObject(address)) {
      throw new Error("The server listens on no TCP port");
    }
    return `http://${HOST}:${String(address.port)}`;
  }
}
