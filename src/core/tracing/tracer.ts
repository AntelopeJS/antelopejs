import { AsyncLocalStorage } from "node:async_hooks";
import {
  type ChannelListener,
  subscribe,
  tracingChannel,
  unsubscribe,
} from "node:diagnostics_channel";
import {
  ClientRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { isObject } from "../../utils";
import {
  closeSpan,
  formatTraceparent,
  openSpan,
  parseTraceparent,
  type Span,
  SpanKind,
} from "./span";

const HTTP_REQUEST_CHANNEL = "antelopejs.http.request";
const DATABASE_STATEMENT_CHANNEL = "antelopejs.database.statement";
/** What Node publishes as a `fetch` or a `node:http` request is made, while its headers can still change. */
const OUTGOING_REQUEST_CHANNELS = [
  "undici:request:create",
  "http.client.request.created",
];

const TRACEPARENT_HEADER = "traceparent";
const FIRST_SERVER_ERROR = 500;
const ABORTED_REQUEST = "The connection closed before the response ended";

/** Receives each span once, when its operation ends. */
type SpanSink = (span: Span) => void;

/** What an API module publishes for each request it serves. */
interface HttpRequestMessage {
  readonly context: {
    readonly rawRequest: IncomingMessage;
    readonly rawResponse: ServerResponse;
    readonly url: URL;
    readonly error?: unknown;
  };
  readonly route: string | undefined;
}

/** What a database module publishes for each statement it sends. */
interface DatabaseStatementMessage {
  readonly system: string;
  readonly text: string;
  readonly error?: unknown;
}

type Thrown = DatabaseStatementMessage["error"];

/** The request behind a `fetch`, as undici publishes it. */
interface FetchRequest {
  addHeader(name: string, value: string): void;
}

/** The names OpenTelemetry gives the engines whose dialect is named otherwise. */
const DATABASE_SYSTEMS = new Map([
  ["postgres", "postgresql"],
  ["sqlserver", "microsoft.sql_server"],
]);

const STATEMENT_VERB = /^\s*(\w+)/;
const STATEMENT_TABLE =
  /\b(?:FROM|INTO|UPDATE)\s+((?:["`[]?[\w-]+["`\]]?\.?)+)/;
const IDENTIFIER_QUOTES = /["`[\]]/g;

/** Names a statement in a few words, such as `SELECT shop.orders`. */
function summarize(text: string): string {
  const verb = STATEMENT_VERB.exec(text)?.[1] ?? "statement";
  const table = STATEMENT_TABLE.exec(text)?.[1]?.replace(IDENTIFIER_QUOTES, "");
  return table ? `${verb} ${table}` : verb;
}

function messageOf(error: Thrown): string {
  return error instanceof Error ? error.message : String(error);
}

function failureOf(
  response: ServerResponse,
  error: Thrown,
): string | undefined {
  if (!response.writableFinished) {
    return ABORTED_REQUEST;
  }
  if (response.statusCode < FIRST_SERVER_ERROR) {
    return undefined;
  }
  return error === undefined ? "" : messageOf(error);
}

/** Opens the span of a request, which ends when its response closes, whichever side closes it. */
function traceRequest(
  { context, route }: HttpRequestMessage,
  sink: SpanSink,
): Span {
  const { rawRequest, rawResponse, url } = context;
  const method = rawRequest.method ?? "GET";
  const caller = rawRequest.headers[TRACEPARENT_HEADER]?.toString();
  const span = openSpan(parseTraceparent(caller), {
    name: route ? `${method} ${route}` : method,
    kind: SpanKind.Server,
    attributes: {
      "http.request.method": method,
      "url.path": url.pathname,
      "url.scheme": url.protocol.slice(0, -1),
      ...(route && { "http.route": route }),
    },
  });
  rawResponse.once("close", () => {
    if (rawResponse.headersSent) {
      span.attributes["http.response.status_code"] = rawResponse.statusCode;
    }
    span.failure = failureOf(rawResponse, context.error);
    closeSpan(span);
    sink(span);
  });
  return span;
}

function traceStatement(
  { system, text }: DatabaseStatementMessage,
  parent: Span,
): Span {
  return openSpan(parent, {
    name: summarize(text),
    kind: SpanKind.Client,
    attributes: {
      "db.system.name": DATABASE_SYSTEMS.get(system) ?? system,
      "db.query.text": text,
    },
  });
}

function isFetchRequest(request: unknown): request is FetchRequest {
  return isObject(request) && typeof request.addHeader === "function";
}

/**
 * Turns the diagnostics channels of the project's modules into spans: one for each request an API
 * module serves, and under it one for each statement a database module sends. An outgoing `fetch`
 * or `node:http` request names the span of the request that makes it as its parent. A statement no
 * request caused, such as a migration or a polling loop, belongs to no trace and is left out.
 *
 * @returns a function that stops the tracing
 */
export function traceRequests(sink: SpanSink): () => void {
  const current = new AsyncLocalStorage<Span>();
  const requests = tracingChannel<Span, HttpRequestMessage>(
    HTTP_REQUEST_CHANNEL,
  );
  const statements = tracingChannel<
    DatabaseStatementMessage,
    DatabaseStatementMessage
  >(DATABASE_STATEMENT_CHANNEL);
  const running = new WeakMap<DatabaseStatementMessage, Span>();

  const statementEvents = {
    start(message: DatabaseStatementMessage) {
      const parent = current.getStore();
      if (parent) {
        running.set(message, traceStatement(message, parent));
      }
    },
    end() {},
    asyncStart() {},
    asyncEnd(message: DatabaseStatementMessage) {
      const span = running.get(message);
      if (span) {
        closeSpan(span);
        sink(span);
      }
    },
    error(message: DatabaseStatementMessage) {
      const span = running.get(message);
      if (span) {
        span.failure = messageOf(message.error);
      }
    },
  };

  const propagate: ChannelListener = (message) => {
    const span = current.getStore();
    if (!span || !isObject(message)) {
      return;
    }
    const { request } = message;
    if (request instanceof ClientRequest) {
      request.setHeader(TRACEPARENT_HEADER, formatTraceparent(span));
    } else if (isFetchRequest(request)) {
      request.addHeader(TRACEPARENT_HEADER, formatTraceparent(span));
    }
  };

  requests.start.bindStore(current, (message) => traceRequest(message, sink));
  statements.subscribe(statementEvents);
  OUTGOING_REQUEST_CHANNELS.forEach((name) => subscribe(name, propagate));
  return () => {
    requests.start.unbindStore(current);
    statements.unsubscribe(statementEvents);
    OUTGOING_REQUEST_CHANNELS.forEach((name) => unsubscribe(name, propagate));
  };
}
