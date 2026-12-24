import { Logging } from "@antelopejs/interface-core/logging";
import { AsyncLocalStorage } from "node:async_hooks";

import type { Span } from "./span";

const TRACES_PATH = "v1/traces";
const BATCH_SIZE = 512;
const QUEUE_LIMIT = 2048;
const FLUSH_INTERVAL_MS = 1000;
const REQUEST_TIMEOUT_MS = 3000;
const ERROR_STATUS = 2;
const MICROSECONDS = 1000;
const NANOSECONDS_SUFFIX = "000";

const Logger = new Logging.Channel("tracing");

function unixNanoseconds(milliseconds: number): string {
  return `${Math.round(milliseconds * MICROSECONDS)}${NANOSECONDS_SUFFIX}`;
}

function encodeAttribute([key, value]: [string, string | number]) {
  return {
    key,
    value:
      value === Number(value) ? { intValue: value } : { stringValue: value },
  };
}

function encodeSpan(span: Span) {
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    kind: span.kind,
    startTimeUnixNano: unixNanoseconds(span.startedAt),
    endTimeUnixNano: unixNanoseconds(span.endedAt),
    attributes: Object.entries(span.attributes).map(encodeAttribute),
    ...(span.failure !== undefined && {
      status: { code: ERROR_STATUS, message: span.failure },
    }),
  };
}

function encodeBatch(serviceName: string, spans: Span[]): string {
  const attributes = [encodeAttribute(["service.name", serviceName])];
  return JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes },
        scopeSpans: [
          {
            scope: { name: "@antelopejs/core" },
            spans: spans.map(encodeSpan),
          },
        ],
      },
    ],
  });
}

/** Why a `fetch` failed, which its error tells in its `cause`. */
function reasonOf(error: Error["cause"]): string {
  return error instanceof Error && error.cause !== undefined
    ? reasonOf(error.cause)
    : String(error);
}

/**
 * Sends spans to an OTLP/HTTP collector as JSON, in batches, one request at a time. It never slows
 * nor fails the project: past {@link QUEUE_LIMIT} waiting spans new ones are dropped, and a batch the
 * collector refuses is lost.
 */
export class OtlpExporter {
  private readonly url: string;
  private readonly timer: NodeJS.Timeout;
  private queue: Span[] = [];
  private sending: Promise<void> | undefined;
  private dropped = 0;
  private isFailing = false;

  /** Sends what waits. Bound to the context it is built in, so no request it is called from owns the sending. */
  readonly flush = AsyncLocalStorage.bind((): Promise<void> => {
    this.sending ??= this.sendQueue().finally(() => {
      this.sending = undefined;
    });
    return this.sending;
  });

  constructor(
    endpoint: string,
    private readonly serviceName: string,
  ) {
    this.url = `${endpoint.replace(/\/+$/, "")}/${TRACES_PATH}`;
    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.timer.unref();
  }

  add(span: Span): void {
    if (this.queue.length >= QUEUE_LIMIT) {
      this.dropped += 1;
      return;
    }
    this.queue.push(span);
    if (this.queue.length === BATCH_SIZE) {
      void this.flush();
    }
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
    await this.flush();
  }

  private async sendQueue(): Promise<void> {
    while (this.queue.length > 0) {
      await this.send(this.queue.splice(0, BATCH_SIZE));
    }
    if (this.dropped > 0) {
      Logger.Warn(
        `Dropped ${this.dropped} spans the collector was too slow to take`,
      );
      this.dropped = 0;
    }
  }

  private async send(spans: Span[]): Promise<void> {
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeBatch(this.serviceName, spans),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.arrayBuffer();
      this.report(response.ok ? undefined : `HTTP ${response.status}`);
    } catch (error) {
      this.report(reasonOf(error));
    }
  }

  /** Warns of the first failure of a series, not of every batch a collector that is down refuses. */
  private report(failure: string | undefined): void {
    if (failure !== undefined && !this.isFailing) {
      Logger.Warn(`Could not send spans to ${this.url}: ${failure}`);
    }
    this.isFailing = failure !== undefined;
  }
}
