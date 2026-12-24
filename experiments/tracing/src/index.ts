import {
  Controller,
  Get,
  HTTPResult,
  Parameter,
} from "@antelopejs/interface-api";
import { Schema } from "@antelopejs/interface-database";

interface Customer {
  _id: string;
  name: string;
}

interface Order {
  _id: string;
  customer: string;
}

interface OrderLine {
  _id: string;
  order: string;
  sku: string;
  quantity: number;
}

interface Stock {
  _id: string;
  units: number;
}

const ORDERS = 1000;
const LINES_PER_ORDER = 3;

const shop = new Schema<{
  customers: Customer;
  orders: Order;
  lines: OrderLine;
  stock: Stock;
}>("tracing_demo", {
  customers: { fields: { name: "string" }, indexes: {} },
  orders: { fields: { customer: "string" }, indexes: {} },
  lines: {
    fields: { order: "string", sku: "string", quantity: "number" },
    indexes: { order: {} },
  },
  stock: { fields: { units: "number" }, indexes: {} },
});

let baseUrl = "";

export class ShopController extends Controller("/") {
  /** No database: the smallest request, where the cost of a span weighs most. */
  @Get("hello")
  hello() {
    return { message: "Hello World" };
  }

  /** Three reads: the order, its customer, its lines. */
  @Get("orders/:id")
  async order(@Parameter("id") id: string) {
    const db = shop.instance();
    const order = await db.table("orders").get(id).run();
    if (!order) {
      return new HTTPResult(404, "No such order");
    }
    const [customer, lines] = await Promise.all([
      db.table("customers").get(order.customer).run(),
      db.table("lines").getAll(id, "order").run(),
    ]);
    return { ...order, customer, lines };
  }

  /** Calls another service, this same server, whose spans must join the trace. */
  @Get("orders/:id/availability")
  async availability(@Parameter("id") id: string) {
    const lines = await shop
      .instance()
      .table("lines")
      .getAll(id, "order")
      .run();
    return Promise.all(
      lines.map(async ({ sku, quantity }) => {
        const answer = await fetch(`${baseUrl}/stock/${sku}`);
        return { sku, available: Number(await answer.text()) >= quantity };
      }),
    );
  }

  @Get("stock/:sku")
  async stock(@Parameter("sku") sku: string) {
    const stock = await shop.instance().table("stock").get(sku).run();
    return String(stock?.units ?? 0);
  }

  @Get("broken")
  async broken() {
    await shop.instance().table("stock").get("sku-1").run();
    throw new Error("The warehouse is on fire");
  }
}

export function construct(config: { baseUrl: string }): void {
  baseUrl = config.baseUrl;
}

export async function start(): Promise<void> {
  await shop.createInstance().run();
  const db = shop.instance();
  if ((await db.table("orders").count().run()) === ORDERS) {
    return;
  }
  const ids = Array.from({ length: ORDERS }, (_, index) => index + 1);
  await db
    .table("customers")
    .insert(ids.map((n) => ({ _id: `customer-${n}`, name: `Customer ${n}` })))
    .run();
  await db
    .table("stock")
    .insert(ids.map((n) => ({ _id: `sku-${n}`, units: n % 5 })))
    .run();
  await db
    .table("lines")
    .insert(
      ids.flatMap((n) =>
        Array.from({ length: LINES_PER_ORDER }, (_, line) => ({
          _id: `line-${n}-${line}`,
          order: String(n),
          sku: `sku-${((n + line) % ORDERS) + 1}`,
          quantity: line + 1,
        })),
      ),
    )
    .run();
  await db
    .table("orders")
    .insert(ids.map((n) => ({ _id: String(n), customer: `customer-${n}` })))
    .run();
}
