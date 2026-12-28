import { expect } from "chai";
import * as ts from "typescript";

import {
  ConfigEditError,
  removeModuleEntry,
  setModuleEntry,
} from "../../../src/core/config";

const FILE = "antelope.config.ts";

const CONFIG = `import { defineConfig } from "@antelopejs/interface-core/config";

// Preferred port only.
const port = process.env.PORT ?? "5010";

export default defineConfig({
  name: "demo",
  modules: {
    api: {
      source: { type: "package", package: "@antelopejs/api", version: "^1.3.1" },
      // Keeps its own comment.
      config: { servers: [{ protocol: "http", port }] },
    },
  },
});
`;

const LANG_SOURCE = {
  type: "package" as const,
  package: "@antelopejs/dms-lang",
  version: "^0.1.1",
};

describe("config editor", () => {
  it("adds an entry after the others, leaving the rest of the file as it was", () => {
    const edited = setModuleEntry(ts, FILE, CONFIG, "@antelopejs/dms-lang", {
      source: LANG_SOURCE,
      optional: true,
    });
    expect(edited).to.contain('const port = process.env.PORT ?? "5010";');
    expect(edited).to.contain("// Keeps its own comment.");
    expect(edited).to.contain(
      [
        '    "@antelopejs/dms-lang": {',
        "      source: {",
        '        type: "package",',
        '        package: "@antelopejs/dms-lang",',
        '        version: "^0.1.1",',
        "      },",
        "      optional: true,",
        "    },",
        "  },",
        "});",
      ].join("\n"),
    );
    const untouchedHead = CONFIG.slice(0, CONFIG.indexOf("    },\n  },"));
    expect(edited.startsWith(untouchedHead)).to.equal(true);
  });

  it("writes a non-ASCII identifier key bare and a dashed key quoted", () => {
    const withCafe = setModuleEntry(ts, FILE, CONFIG, "café", {
      source: LANG_SOURCE,
    });
    const edited = setModuleEntry(ts, FILE, withCafe, "my-module", {
      source: LANG_SOURCE,
    });
    expect(edited).to.contain("\n    café: {\n");
    expect(edited).to.contain('\n    "my-module": {\n');
  });

  it("rewrites, adds and removes single fields of an existing entry", () => {
    const added = setModuleEntry(ts, FILE, CONFIG, "@antelopejs/dms-lang", {
      source: LANG_SOURCE,
    });
    const paused = setModuleEntry(ts, FILE, added, "@antelopejs/dms-lang", {
      source: { ...LANG_SOURCE, version: "^0.2.0" },
      disabled: true,
    });
    expect(paused).to.contain('version: "^0.2.0"');
    expect(paused).to.contain("      disabled: true,");
    const resumed = setModuleEntry(ts, FILE, paused, "@antelopejs/dms-lang", {
      disabled: undefined,
    });
    expect(resumed).not.to.contain("disabled");
    expect(resumed).to.contain('version: "^0.2.0"');
  });

  it("removes an entry and gives the original file back", () => {
    const added = setModuleEntry(ts, FILE, CONFIG, "@antelopejs/dms-lang", {
      source: LANG_SOURCE,
    });
    expect(removeModuleEntry(ts, FILE, added, "@antelopejs/dms-lang")).to.equal(
      CONFIG,
    );
    expect(removeModuleEntry(ts, FILE, CONFIG, "missing")).to.equal(CONFIG);
  });

  it("edits a field of an entry declared by a version string", () => {
    const shorthand = `export default {\n  name: "x",\n  modules: {\n    "@antelopejs/dms-lang": "^0.1.0",\n  },\n};\n`;
    const edited = setModuleEntry(ts, FILE, shorthand, "@antelopejs/dms-lang", {
      disabled: true,
    });
    expect(edited).to.contain('version: "^0.1.0"');
    expect(edited).to.contain("disabled: true");
  });

  it("adds the modules object when the file has none", () => {
    const edited = setModuleEntry(
      ts,
      FILE,
      `export default {\n  name: "x",\n};\n`,
      "m",
      { source: { type: "package", package: "m", version: "1.0.0" } },
    );
    expect(edited).to.contain("  modules: {\n    m: {\n");
  });

  it("refuses a configuration built by a function", () => {
    expect(() =>
      setModuleEntry(ts, FILE, "export default () => ({ name: 'x' });\n", "m", {
        disabled: true,
      }),
    ).to.throw(ConfigEditError);
  });
});

describe("config editor on declarations it cannot read", () => {
  const change = { disabled: true };

  for (const [label, source] of [
    [
      "a `modules` given by name",
      'const modules = { api: "1.0.0" };\nexport default {\n  modules,\n};\n',
    ],
    [
      "a `modules` that a spread may give",
      "export default {\n  ...base,\n};\n",
    ],
    [
      "a module given by name",
      "export default {\n  modules: {\n    api,\n  },\n};\n",
    ],
    [
      "a module that a spread may give",
      "export default {\n  modules: {\n    ...shared,\n  },\n};\n",
    ],
    [
      "a module under a computed key",
      'export default {\n  modules: {\n    [key]: "1.0.0",\n  },\n};\n',
    ],
  ]) {
    it(`refuses to save or remove ${label}`, () => {
      expect(() => setModuleEntry(ts, FILE, source, "api", change)).to.throw(
        ConfigEditError,
      );
      expect(() => removeModuleEntry(ts, FILE, source, "api")).to.throw(
        ConfigEditError,
      );
    });
  }

  it("refuses to rewrite a field given by name, or remove one a spread may give", () => {
    const entry = (fields: string) =>
      `export default {\n  modules: {\n    api: { ${fields} },\n  },\n};\n`;

    expect(() =>
      setModuleEntry(ts, FILE, entry("source, config"), "api", { config: 1 }),
    ).to.throw(ConfigEditError);
    expect(() =>
      setModuleEntry(ts, FILE, entry("...shared"), "api", {
        disabled: undefined,
      }),
    ).to.throw(ConfigEditError);
  });

  it("adds a module beside others given by name", () => {
    const source = "export default {\n  modules: {\n    api,\n  },\n};\n";

    expect(setModuleEntry(ts, FILE, source, "dms", change)).to.contain(
      "    api,\n    dms: {\n",
    );
  });
});

describe("config editor on values a literal cannot hold", () => {
  for (const [label, value] of [
    ["a RegExp", /dev/],
    ["a Date", new Date(0)],
    ["an infinite number", Number.POSITIVE_INFINITY],
    ["a function", () => 1],
  ] as const) {
    it(`refuses to write ${label}`, () => {
      expect(() =>
        setModuleEntry(ts, FILE, CONFIG, "api", { config: { list: [value] } }),
      ).to.throw(ConfigEditError);
    });
  }
});

describe("config editor around comments and line ends", () => {
  const change = { disabled: true };
  const modules = (...lines: string[]) =>
    ["export default {", "  modules: {", ...lines, "  },", "};", ""].join("\n");
  const added = ["    dms: {", "      disabled: true,", "    },"];

  for (const [label, before, after] of [
    [
      "before the comma",
      '    api: "1" /* pinned */,',
      '    api: "1" /* pinned */,',
    ],
    ["after the comma", '    api: "1", // pinned', '    api: "1", // pinned'],
    ["with no comma", '    api: "1" // pinned', '    api: "1", // pinned'],
  ]) {
    it(`keeps a comment ${label} on its line when it adds a module`, () => {
      expect(setModuleEntry(ts, FILE, modules(before), "dms", change)).to.equal(
        modules(after, ...added),
      );
    });
  }

  for (const line of [
    '    api: "1", // pinned',
    '    api: "1" /* pinned */,',
  ]) {
    it(`removes ${line.trim()} with its comment and its line`, () => {
      const other = '    other: "2",';

      expect(removeModuleEntry(ts, FILE, modules(line, other), "api")).to.equal(
        modules(other),
      );
    });
  }

  it("indents like the configuration, not like a comment above it", () => {
    const header = "/**\n * Demo.\n */\n";

    expect(
      setModuleEntry(
        ts,
        FILE,
        header + modules('    api: "1",'),
        "dms",
        change,
      ),
    ).to.equal(header + modules('    api: "1",', ...added));
  });

  it("keeps the CRLF line ends of the file", () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const source = crlf(modules('    api: "1",'));
    const edited = setModuleEntry(ts, FILE, source, "dms", change);

    expect(edited).to.equal(crlf(modules('    api: "1",', ...added)));
    expect(removeModuleEntry(ts, FILE, edited, "dms")).to.equal(source);
  });

  for (const [name, head, tail] of [
    ["satisfies", "export default {", "} satisfies AntelopeConfig;"],
    ["as", "export default {", "} as AntelopeConfig;"],
    [
      "satisfies inside defineConfig()",
      "export default defineConfig({",
      "} satisfies AntelopeConfig);",
    ],
    ["a constant", "const config = {", "};\nexport default config;"],
  ]) {
    it(`edits the modules of a configuration exported through ${name}`, () => {
      const config = (entries: string) =>
        `${head}\n  name: "demo",\n  modules: {\n${entries}  },\n${tail}\n`;
      const source = config('    api: "1",\n');

      const edited = setModuleEntry(ts, FILE, source, "dms", change);

      expect(edited).to.equal(
        config(`${['    api: "1",', ...added].join("\n")}\n`),
      );
      expect(removeModuleEntry(ts, FILE, edited, "dms")).to.equal(source);
    });
  }
});
