import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import sinon from "sinon";

import {
  commandsProjectLoggingSetCommand as cmdSet,
  commonModule as common,
} from "../../src/cli";
import { cliUiModule as cliUi, stripAnsi } from "../../src/core/output";
import { collectStderr } from "./capture-output";
import { useColorLevel } from "./color-environment";
import { fakePrompts, type FakePrompts } from "./fake-prompts";
import { UNSET_EXIT_CODE } from "./exit-code";

const PROJECT_FOLDER = "/tmp/project";

interface SetCommandStubs {
  readConfig: sinon.SinonStub;
  writeConfig: sinon.SinonStub;
  feedback: () => string;
  info: sinon.SinonStub;
  success: sinon.SinonStub;
  warning: sinon.SinonStub;
}

/** A config as a file can hold it: any logging field may be `null`, which the type of a loaded config does not admit. */
export type StoredConfig = Omit<Partial<AntelopeConfig>, "logging"> & {
  logging?: {
    [Field in keyof NonNullable<AntelopeConfig["logging"]>]:
      | NonNullable<AntelopeConfig["logging"]>[Field]
      | null;
  };
};

export function stubSetCommand(config: StoredConfig): SetCommandStubs {
  const readConfig: sinon.SinonStub = sinon.stub(common, "readConfig");
  readConfig.resolves(config);
  const stubs: SetCommandStubs = {
    readConfig,
    writeConfig: sinon.stub(common, "writeConfig").resolves(),
    feedback: collectStderr(),
    info: sinon.stub(cliUi, "info"),
    success: sinon.stub(cliUi, "success"),
    warning: sinon.stub(cliUi, "warning"),
  };
  sinon.stub(cliUi, "error");
  return stubs;
}

export async function runSet(...args: string[]): Promise<void> {
  await cmdSet().parseAsync([
    "node",
    "test",
    "--project",
    PROJECT_FOLDER,
    ...args,
  ]);
}

export function messagesOf(stub: sinon.SinonStub): string[] {
  return stub.getCalls().map((call) => stripAnsi(String(call.args[0])));
}

/**
 * Registers the hooks of a `logging set` suite: plain text output, a session
 * that can ask questions or not, and every stub restored after each test.
 * Returns the prompts of the running test, to queue answers on.
 */
export function useSetCommandSandbox(
  isInteractive: boolean,
): () => FakePrompts {
  let prompts: FakePrompts | undefined;
  useColorLevel(false);

  beforeEach(() => {
    prompts = fakePrompts({ isInteractive });
  });

  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  return () => {
    if (!prompts) {
      throw new Error("The prompts only exist while a test runs");
    }
    return prompts;
  };
}
