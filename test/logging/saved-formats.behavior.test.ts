import { RunWithResponsibleModule } from "@antelopejs/interface-core";
import type { AntelopeLogging } from "@antelopejs/interface-core/config";
import { Logging } from "@antelopejs/interface-core/logging";
import { expect } from "chai";
import * as sinon from "sinon";

import {
  defaultConfigLogging,
  setLogAudience,
  setupAntelopeProjectLogging,
} from "../../src/logging";
import { captureOutput } from "../helpers/capture-output";
import { setColorLevel, useColorLevel } from "../helpers/color-environment";

const CUSTOM_LEVEL_ID = 25;
const RED_OPEN = "\u001b[31m";
const BOLD_OPEN = "\u001b[1m";
const RESET = "\u001b[0m";

function setupWithFormatter(
  formatter: Record<string, string>,
  overrides: AntelopeLogging = {},
): void {
  setupAntelopeProjectLogging({ enabled: true, formatter, ...overrides });
}

describe("saved logging formats", () => {
  useColorLevel(false);

  beforeEach(() => {
    setLogAudience("app");
  });

  afterEach(() => {
    sinon.restore();
    setupAntelopeProjectLogging({ enabled: false });
  });

  it("renders a level with its saved template", () => {
    setupWithFormatter({ "20": "<{{LEVEL_NAME}}> {{CHANNEL}}: {{ARGS}}" });

    const output = captureOutput(() => Logging.Info("service", "ready"));

    expect(output.stdout).to.equal("<INFO> main: service ready\n");
  });

  it("keeps the built-in format for a level without a saved template", () => {
    setupWithFormatter({ "20": "custom {{ARGS}}" });

    const output = captureOutput(() => Logging.Warn("careful"));

    expect(output.stdout).to.match(/\[WARN\] careful\n$/);
  });

  it("renders a level without its own template with the default one", () => {
    setupWithFormatter({ default: "fallback {{ARGS}}" });

    const custom = captureOutput(() =>
      Logging.Write(CUSTOM_LEVEL_ID, "main", "custom level"),
    );
    const info = captureOutput(() => Logging.Info("standard level"));

    expect(custom.stdout).to.equal("fallback custom level\n");
    expect(info.stdout).to.match(/\[INFO\] standard level\n$/);
  });

  it("keeps the built-in format for templates equal to the built-in ones", () => {
    setupWithFormatter({ ...defaultConfigLogging.formatter });

    const output = captureOutput(() => Logging.Info("service ready"));

    expect(output.stdout).to.match(/\[INFO\] service ready\n$/);
    expect(output.stdout).to.not.contain("{{");
  });

  it("formats the date with the configured date format", () => {
    setupWithFormatter({ "20": "{{DATE}} {{ARGS}}" }, { dateFormat: "yyyy" });

    const output = captureOutput(() => Logging.Info("dated"));

    expect(output.stdout).to.equal(`${new Date().getFullYear()} dated\n`);
  });

  it("renders the responsible module when module tracking is on", () => {
    setupWithFormatter(
      { "20": "[{{MODULE}}] {{ARGS}}" },
      { moduleTracking: { enabled: true, includes: [], excludes: [] } },
    );

    const output = captureOutput(() =>
      RunWithResponsibleModule("billing", () => Logging.Info("charged")),
    );

    expect(output.stdout).to.equal("[billing] charged\n");
  });

  it("routes a templated ERROR line to stderr", () => {
    setupWithFormatter({ "40": "E {{ARGS}}" });

    const output = captureOutput(() => Logging.Error("boom"));

    expect(output.stderr).to.equal("E boom\n");
    expect(output.stdout).to.equal("");
  });

  it("applies style directives when colors are on", () => {
    setColorLevel(true);
    setupWithFormatter({ "20": "{{chalk.red.bold}}{{ARGS}}" });

    const output = captureOutput(() => Logging.Info("alert"));

    expect(output.stdout).to.equal(`${RED_OPEN}${BOLD_OPEN}alert${RESET}\n`);
  });

  it("drops style directives when colors are off", () => {
    setupWithFormatter({ "20": "{{chalk.red}}{{ARGS}}{{chalk.reset}}" });

    const output = captureOutput(() => Logging.Info("plain"));

    expect(output.stdout).to.equal("plain\n");
  });

  it("keeps a placeholder named like an Object.prototype member as written", () => {
    setupWithFormatter({
      "20": "{{constructor}}|{{toString}}|{{__proto__}}|{{hasOwnProperty}} {{ARGS}}",
    });

    const output = captureOutput(() => Logging.Info("kept"));

    expect(output.stdout).to.equal(
      "{{constructor}}|{{toString}}|{{__proto__}}|{{hasOwnProperty}} kept\n",
    );
  });

  it("keeps unknown placeholders and styles as written", () => {
    setupWithFormatter({ "20": "{{UNKNOWN}} {{chalk.sparkly}} {{ARGS}}" });

    const output = captureOutput(() => Logging.Info("kept"));

    expect(output.stdout).to.equal("{{UNKNOWN}} {{chalk.sparkly}} kept\n");
  });
});

describe("colors of a log line whose stream is a file", () => {
  const isStdoutTerminal = process.stdout.isTTY;
  const isStderrTerminal = process.stderr.isTTY;

  beforeEach(() => {
    const { CI, FORCE_COLOR, NO_COLOR, ...env } = process.env;
    sinon.stub(process, "env").value({ ...env, TERM: "xterm" });
  });

  afterEach(() => {
    sinon.restore();
    process.stdout.isTTY = isStdoutTerminal;
    process.stderr.isTTY = isStderrTerminal;
    setLogAudience("app");
    setupAntelopeProjectLogging({ enabled: false });
  });

  for (const [format, formatter] of [
    ["built-in", {}],
    ["saved", { "20": "{{chalk.red}}{{ARGS}}", "40": "{{chalk.red}}{{ARGS}}" }],
  ] as const) {
    for (const [file, terminal] of [
      ["stdout", "stderr"],
      ["stderr", "stdout"],
    ] as const) {
      it(`follow that stream, not the other one: ${file} to a file, ${format} format`, () => {
        setupWithFormatter(formatter);
        process[file].isTTY = false;
        process[terminal].isTTY = true;

        const output = captureOutput(() => {
          Logging.Info("on stdout");
          Logging.Error("on stderr");
        });

        expect(output[file]).to.include("on ").and.not.include("\u001b[");
        expect(output[terminal]).to.include("\u001b[");
      });
    }
  }
});
