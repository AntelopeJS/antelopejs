import { expect } from "chai";
import { once } from "node:events";
import http from "node:http";

import {
  ShutdownManager,
  traceProjectRequests,
} from "../../../src/core/runtime";
import { defined } from "../../helpers/defined";
import {
  attributesOf,
  isTraced,
  type ReceivedSpan,
  sendStatement,
  TracedService,
} from "../../helpers/traced-service";

const CALLER_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const CALLER_SPAN = "00f067aa0ba902b7";
const SAMPLED = `00-${CALLER_TRACE}-${CALLER_SPAN}-01`;
const UNSAMPLED = `00-${CALLER_TRACE}-${CALLER_SPAN}-00`;
const SQL = 'SELECT "t0"."_id" FROM "shop"."orders" AS "t0" WHERE "_id" = $1';
const SERVER_KIND = 2;
const CLIENT_KIND = 3;
const ERROR_STATUS = 2;
const STATEMENTS_OF_THREE_BATCHES = 1100;

const initialEndpoint = process.env.ANTELOPEJS_TRACING_ENDPOINT;
let service: TracedService;
let shutdown: ShutdownManager;

async function traceTo(endpoint: string): Promise<void> {
  process.env.ANTELOPEJS_TRACING_ENDPOINT = endpoint;
  shutdown = new ShutdownManager();
  await traceProjectRequests("shop", shutdown);
}

async function serve(traceparent?: string): Promise<ReceivedSpan[]> {
  const headers = new Headers(traceparent ? { traceparent } : undefined);
  await (await fetch(service.requestUrl, { headers })).text();
  await shutdown.shutdown();
  return service.received;
}

function useTracedService(): void {
  beforeEach(async () => {
    service = new TracedService();
    await service.start();
    await traceTo(service.collectorOrigin);
  });

  afterEach(async () => {
    await shutdown.shutdown();
    service.stop();
    if (initialEndpoint === undefined) {
      delete process.env.ANTELOPEJS_TRACING_ENDPOINT;
    } else {
      process.env.ANTELOPEJS_TRACING_ENDPOINT = initialEndpoint;
    }
  });
}

describe("the trace of a request", () => {
  useTracedService();

  it("joins the request and its statements to the caller's trace", async () => {
    service.handler = async (response) => {
      await sendStatement(SQL);
      response.end();
    };
    const spans = await serve(SAMPLED);
    expect(spans).to.have.length(2);
    const request = defined(spans.find(({ kind }) => kind === SERVER_KIND));
    const statement = defined(spans.find(({ kind }) => kind === CLIENT_KIND));
    expect(request).to.include({
      name: "GET /orders/:id",
      traceId: CALLER_TRACE,
      parentSpanId: CALLER_SPAN,
    });
    expect(request).not.to.have.property("status");
    expect(attributesOf(request)).to.include({
      "http.route": "/orders/:id",
      "url.path": "/orders/7",
      "http.response.status_code": 200,
    });
    expect(statement).to.include({
      name: "SELECT shop.orders",
      traceId: CALLER_TRACE,
      parentSpanId: request.spanId,
    });
    expect(attributesOf(statement)).to.deep.equal({
      "db.system.name": "postgresql",
      "db.query.text": SQL,
    });
  });

  it("dates a span in epoch nanoseconds", async () => {
    const before = BigInt(Date.now() - 1) * 1_000_000n;
    const [request] = await serve();
    const after = BigInt(Date.now() + 1) * 1_000_000n;
    const started = BigInt(request.startTimeUnixNano);
    const ended = BigInt(request.endTimeUnixNano);
    expect(before <= started && started < ended && ended <= after).to.equal(
      true,
    );
  });

  it("is handed on to the services the request calls", async () => {
    service.handler = async (response) => {
      await (await fetch(service.downstreamOrigin)).text();
      await once(
        http.get(service.downstreamOrigin, (answer) => answer.resume()),
        "close",
      );
      response.end();
    };
    const [request] = await serve(SAMPLED);
    const expected = `00-${CALLER_TRACE}-${request.spanId}-01`;
    expect(service.forwarded).to.deep.equal([expected, expected]);
  });

  it("arrives whole when one request fills several batches, none of them part of it", async () => {
    service.handler = async (response) => {
      for (let sent = 0; sent < STATEMENTS_OF_THREE_BATCHES; sent += 1) {
        await sendStatement(SQL);
      }
      response.end();
    };
    const spans = await serve();
    expect(spans).to.have.length(STATEMENTS_OF_THREE_BATCHES + 1);
    expect(service.collectorHeaders).to.have.length.above(1);
    for (const headers of service.collectorHeaders) {
      expect(headers).not.to.have.property("traceparent");
    }
  });

  it("is not recorded when its caller left it out, and is still handed on", async () => {
    service.handler = async (response) => {
      await sendStatement(SQL);
      await (await fetch(service.downstreamOrigin)).text();
      response.end();
    };
    expect(await serve(UNSAMPLED)).to.deep.equal([]);
    const [version, traceId, spanId, flags] = defined(
      service.forwarded[0],
    ).split("-");
    expect([version, traceId, flags]).to.deep.equal(["00", CALLER_TRACE, "00"]);
    expect(spanId).not.to.equal(CALLER_SPAN);
  });

  it("says why the request failed", async () => {
    service.failure = new Error("out of stock");
    service.handler = async (response) => void response.writeHead(500).end();
    const [request] = await serve();
    expect(request.status).to.deep.equal({
      code: ERROR_STATUS,
      message: "out of stock",
    });
  });

  it("ends when the client goes away, without a status the client never got", async () => {
    const client = http.get(service.requestUrl);
    client.on("error", () => undefined);
    await new Promise<void>((resolve) => {
      service.handler = async (response) => {
        response.once("close", resolve);
        client.destroy();
      };
    });
    await shutdown.shutdown();
    const [request] = service.received;
    expect(request.status?.code).to.equal(ERROR_STATUS);
    expect(attributesOf(request)).not.to.have.property(
      "http.response.status_code",
    );
  });

  it("leaves out a statement no request caused", async () => {
    await sendStatement(SQL);
    await shutdown.shutdown();
    expect(service.received).to.deep.equal([]);
  });
});

describe("the traceparent of a request", () => {
  useTracedService();

  for (const invalid of [
    `00-${"0".repeat(32)}-${CALLER_SPAN}-01`,
    `00-${CALLER_TRACE}-${"0".repeat(16)}-01`,
    `ff-${CALLER_TRACE}-${CALLER_SPAN}-01`,
    `${SAMPLED}-extra`,
    SAMPLED.toUpperCase(),
  ]) {
    it(`is ignored when it is invalid: ${invalid}`, async () => {
      const [request] = await serve(invalid);
      expect(request.traceId).to.match(/^[\da-f]{32}$/);
      expect(request.traceId).not.to.equal(CALLER_TRACE);
      expect(request).not.to.have.property("parentSpanId");
    });
  }

  it("is read by its known fields in a later version", async () => {
    const [request] = await serve(SAMPLED.replace(/^00/, "01") + "-extra");
    expect(request.traceId).to.equal(CALLER_TRACE);
  });
});

describe("the tracing of a project", () => {
  useTracedService();

  it("is off without an endpoint", async () => {
    await shutdown.shutdown();
    await traceTo("");
    expect(isTraced()).to.equal(false);
  });

  it("stops with the project", async () => {
    expect(isTraced()).to.equal(true);
    await shutdown.shutdown();
    expect(isTraced()).to.equal(false);
  });

  it("lets requests through when the collector is down", async () => {
    await shutdown.shutdown();
    await traceTo("http://127.0.0.1:1");
    expect(await serve()).to.deep.equal([]);
  });
});
