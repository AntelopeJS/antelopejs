import { expect } from "chai";
import path from "node:path";

import {
  createPalette,
  displayPath,
  formatDuration,
  padVisible,
  pluralize,
  SYMBOL_SETS,
  truncate,
  visibleWidth,
} from "../../../../src/core/output";

describe("output format", () => {
  it("pluralizes regular and irregular nouns", () => {
    expect(pluralize(0, "module")).to.equal("0 modules");
    expect(pluralize(1, "module")).to.equal("1 module");
    expect(pluralize(2, "module")).to.equal("2 modules");
    expect(pluralize(2, "dependency", "dependencies")).to.equal(
      "2 dependencies",
    );
  });

  it("humanizes durations", () => {
    expect(formatDuration(850)).to.equal("850ms");
    expect(formatDuration(999.4)).to.equal("999ms");
    expect(formatDuration(999.6)).to.equal("1.0s");
    expect(formatDuration(2100)).to.equal("2.1s");
    expect(formatDuration(59_949)).to.equal("59.9s");
    expect(formatDuration(59_950)).to.equal("1m 00s");
    expect(formatDuration(65_000)).to.equal("1m 05s");
    expect(formatDuration(754_400)).to.equal("12m 34s");
  });

  it("measures and pads text without its color codes", () => {
    const palette = createPalette(true);
    const name = palette.bold("auth");

    expect(visibleWidth(name)).to.equal(4);
    expect(padVisible(name, 6)).to.equal(`${name}  `);
    expect(padVisible("inventory", 4)).to.equal("inventory");
  });

  it("cuts a text to a width, its ellipsis included", () => {
    const palette = createPalette(true);

    expect(truncate("Installing", 10, SYMBOL_SETS.unicode.ellipsis)).to.equal(
      "Installing",
    );
    expect(
      truncate(palette.bold("Installing"), 8, SYMBOL_SETS.unicode.ellipsis),
    ).to.equal("Install…");
    expect(truncate("Installing", 8, SYMBOL_SETS.ascii.ellipsis)).to.equal(
      "Insta...",
    );
    expect(truncate("Installing", 2, SYMBOL_SETS.ascii.ellipsis)).to.equal(
      "...",
    );
  });

  it("counts and cuts in terminal columns, never inside a character", () => {
    const family = "👨‍👩‍👧";

    expect(visibleWidth("模块")).to.equal(4);
    expect(padVisible("模块", 6)).to.equal("模块  ");
    expect(truncate("模块名称", 8, "…")).to.equal("模块名称");
    expect(truncate("模块名称", 7, "…")).to.equal("模块名…");
    expect(truncate("模块名称", 6, "…")).to.equal("模块…");
    expect(truncate(`${family}${family}`, 3, "…")).to.equal(`${family}…`);
  });

  it("paints nothing when colors are off", () => {
    const palette = createPalette(false);
    const names = [
      "green",
      "red",
      "yellow",
      "blue",
      "cyan",
      "dim",
      "bold",
    ] as const;

    expect(names.map((name) => palette[name]("text"))).to.deep.equal(
      names.map(() => "text"),
    );

    const colored = createPalette(true);
    for (const name of names) {
      expect(colored[name]("text")).to.include("text");
      expect(colored[name]("text")).to.not.equal("text");
    }
  });

  it("shows paths relative to the working directory when inside it", () => {
    const cwd = path.resolve("/work/acme-shop");

    expect(displayPath(path.join(cwd, "modules", "auth"), cwd)).to.equal(
      `.${path.sep}${path.join("modules", "auth")}`,
    );
    expect(displayPath(path.resolve("/usr/bin/ajs-dms"), cwd)).to.equal(
      path.resolve("/usr/bin/ajs-dms"),
    );
    expect(displayPath(path.resolve("/work/acme-shop-2"), cwd)).to.equal(
      path.resolve("/work/acme-shop-2"),
    );
    expect(displayPath(cwd, cwd)).to.equal(cwd);
  });
});
