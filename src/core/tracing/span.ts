import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

const HALF_A_SPAN_ID = 8;
const CURRENT_VERSION = "00";
const SAMPLED_FLAG = 1;
const HEXADECIMAL = 16;
const TRACEPARENT =
  /^(?!ff)([\da-f]{2})-(?!0{32})([\da-f]{32})-(?!0{16})([\da-f]{16})-([\da-f]{2})(-.*)?$/;

/** The OTLP number of each kind of span the core records. */
export enum SpanKind {
  Server = 2,
  Client = 3,
}

type SpanAttributes = Record<string, string | number>;

/** What names a span to the spans under it, in this process or the next. */
export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  /** Whether the trace is recorded. An unsampled one still propagates, so every service leaves it out. */
  readonly sampled: boolean;
}

export interface Span extends TraceContext {
  readonly parentSpanId: string | undefined;
  readonly name: string;
  readonly kind: SpanKind;
  readonly attributes: SpanAttributes;
  /**
   * The epoch time at which the monotonic clock read zero, taken when the trace entered the process:
   * its spans share it, so they line up, and a machine that slept does not shift the next trace.
   */
  readonly clockOrigin: number;
  /** Epoch milliseconds, with fractions. */
  readonly startedAt: number;
  endedAt: number;
  /** Why the operation failed, or `undefined` when it did not. */
  failure: string | undefined;
}

/** Node draws UUIDs from random bytes it keeps ready, which costs far less than a `randomBytes` call per id. */
function newTraceId(): string {
  return randomUUID().replaceAll("-", "");
}

/** Both ends of a UUID, which hold no version or variant digit. */
function newSpanId(): string {
  const uuid = randomUUID();
  return uuid.slice(0, HALF_A_SPAN_ID) + uuid.slice(-HALF_A_SPAN_ID);
}

/** Reads a W3C `traceparent` header. An invalid one is ignored, as the specification asks, and starts a new trace. */
export function parseTraceparent(
  header: string | undefined,
): TraceContext | undefined {
  const [, version, traceId, spanId, flags, extension] =
    TRACEPARENT.exec(header ?? "") ?? [];
  if (!traceId || (version === CURRENT_VERSION && extension)) {
    return undefined;
  }
  const sampled = (parseInt(flags, HEXADECIMAL) & SAMPLED_FLAG) !== 0;
  return { traceId, spanId, sampled };
}

export function formatTraceparent({
  traceId,
  spanId,
  sampled,
}: TraceContext): string {
  return `${CURRENT_VERSION}-${traceId}-${spanId}-${sampled ? "01" : "00"}`;
}

/** Opens a span under `parent`: a span of this process, the caller of another one, or none for a new trace. */
export function openSpan(
  parent: TraceContext | Span | undefined,
  operation: Pick<Span, "name" | "kind" | "attributes">,
): Span {
  const now = performance.now();
  const clockOrigin =
    parent && "clockOrigin" in parent ? parent.clockOrigin : Date.now() - now;
  return {
    ...operation,
    traceId: parent?.traceId ?? newTraceId(),
    spanId: newSpanId(),
    parentSpanId: parent?.spanId,
    sampled: parent?.sampled ?? true,
    clockOrigin,
    startedAt: clockOrigin + now,
    endedAt: 0,
    failure: undefined,
  };
}

export function closeSpan(span: Span): void {
  span.endedAt = span.clockOrigin + performance.now();
}
