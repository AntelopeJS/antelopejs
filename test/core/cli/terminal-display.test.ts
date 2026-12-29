import { expect } from "chai";

import {
  TaskList,
  TerminalDisplay,
  type OutputCapabilities,
} from "../../../src/core/output";
import { MemoryStream } from "../../helpers/memory-ui";

const CAPABILITIES: OutputCapabilities = {
  hasUnicode: true,
  colors: { result: false, feedback: false },
  terminals: { result: false, feedback: false },
};

function createDisplay() {
  const tasks = new TaskList({
    streams: { result: new MemoryStream(), feedback: new MemoryStream() },
    capabilities: CAPABILITIES,
    isLive: false,
  });
  return { display: new TerminalDisplay(() => tasks), tasks };
}

describe("TerminalDisplay", () => {
  it("stays silent while any hold is unreleased and ignores a repeated release", () => {
    const { display, tasks } = createDisplay();

    const first = display.silence();
    const second = display.silence();
    first();
    first();
    const silentWithSecondHeld = tasks.isSilent();
    second();

    expect(silentWithSecondHeld).to.equal(true);
    expect(tasks.isSilent()).to.equal(false);
  });

  it("restores a list that was silent before the hold", () => {
    const { display, tasks } = createDisplay();
    tasks.setSilent(true);

    display.silence()();

    expect(tasks.isSilent()).to.equal(true);
  });
});
