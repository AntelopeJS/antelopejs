import { expect } from "chai";

import { mergeDeep, set } from "../../src/utils";

interface Tree {
  readonly [key: string]: Leaf | undefined;
}
type Leaf = number | string | boolean | readonly number[] | Tree;

const merge = mergeDeep<Tree>;

describe("Object Utilities", () => {
  describe("mergeDeep", () => {
    it("should merge nested objects", () => {
      const target: Tree = { a: { b: 1, c: 2 } };
      const source: Tree = { a: { c: 3, d: 4 } };

      const result = merge(target, source);

      expect(result).to.deep.equal({ a: { b: 1, c: 3, d: 4 } });
    });

    it("should replace arrays instead of merging", () => {
      const target: Tree = { arr: [1, 2] };
      const source: Tree = { arr: [3, 4, 5] };

      const result = merge(target, source);

      expect(result).to.deep.equal({ arr: [3, 4, 5] });
    });

    it("copies a __proto__ key from JSON as data and leaves the result's prototype alone", () => {
      const source = { ["__proto__"]: { polluted: true }, kept: 1 };

      const result = merge({ a: 1 }, source);

      expect(Object.getPrototypeOf(result)).to.equal(Object.prototype);
      expect(Object.hasOwn(result, "__proto__")).to.equal(true);
      expect(Object.hasOwn(result, "kept")).to.equal(true);
      expect("polluted" in result).to.equal(false);
    });

    it("replaces the inherited constructor when the source carries a plain-object constructor key", () => {
      const result = merge({}, { constructor: { name: "mine" } });

      expect(Object.getPrototypeOf(result)).to.equal(Object.prototype);
      expect(result.constructor).to.deep.equal({ name: "mine" });
    });

    it("replaces a value that is not a plain object whole, and never merges it into an empty object", () => {
      const pattern = /^https:\/\/app\.example\.com$/;
      const since = new Date(0);
      const base = { pattern: /staging/, since: new Date(1), plain: /x/ };
      const source = { pattern, since, plain: { a: 1 } };

      const result = mergeDeep<object>({ nested: base }, { nested: source });

      expect(result).to.deep.equal({ nested: { ...source } });
      expect(mergeDeep<object>({ since: { a: 1 } }, { since })).to.deep.equal({
        since,
      });
    });

    it("skips undefined sources", () => {
      const result = merge({ a: 1 }, undefined, { b: 2 });

      expect(result).to.deep.equal({ a: 1, b: 2 });
    });
  });

  describe("set", () => {
    it("should set nested value by path", () => {
      type NestedConfig = { a: { b: number; c?: { d: number } } };
      const obj: NestedConfig = { a: { b: 1 } };
      set(obj, "a.c.d", 42);
      expect(obj.a.c?.d).to.equal(42);
    });

    describe("on values that are not plain objects", () => {
      it("assigns through the setter of a class instance", () => {
        class Pool {
          #max = 10;

          get max(): number {
            return this.#max;
          }

          set max(value: number | string) {
            this.#max = Number(value);
          }
        }
        const pool = new Pool();

        set({ db: { pool } }, "db.pool.max", "20");

        expect(pool.max).to.equal(20);
        expect(Object.hasOwn(pool, "max")).to.equal(false);
      });

      it("writes into the object an inherited getter returns", () => {
        const shared = { a: 1 };
        class Holder {
          get inner() {
            return shared;
          }
        }
        const holder = new Holder();

        set({ holder }, "holder.inner.x", "y");

        expect(shared).to.deep.equal({ a: 1, x: "y" });
        expect(Object.hasOwn(holder, "inner")).to.equal(false);
      });
    });

    describe("with a path segment named __proto__", () => {
      afterEach(() => {
        Reflect.deleteProperty(Object.prototype, "polluted");
      });

      it("stores it as data and leaves Object.prototype alone", () => {
        const obj = {};

        set(obj, "__proto__.polluted", "yes");

        expect(Object.hasOwn(Object.prototype, "polluted")).to.equal(false);
        expect(Object.getPrototypeOf(obj)).to.equal(Object.prototype);
        expect(Object.hasOwn(obj, "__proto__")).to.equal(true);
      });
    });
  });
});
