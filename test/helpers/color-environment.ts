import { saveEnvironment } from "./environment";

const COLOR_VARIABLES = ["FORCE_COLOR", "NO_COLOR"];
const FORCED_COLORS = "1";
const DISABLED_COLORS = "0";

/**
 * Registers hooks that turn colors on or off for each test of the suite
 * through `FORCE_COLOR`, and restore the color variables afterwards.
 */
export function useColorLevel(hasColor: boolean): void {
  let restore: (() => void) | undefined;

  beforeEach(() => {
    restore = saveEnvironment(COLOR_VARIABLES);
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = hasColor ? FORCED_COLORS : DISABLED_COLORS;
  });

  afterEach(() => {
    restore?.();
  });
}

/** Turns colors on or off for the rest of the running test. */
export function setColorLevel(hasColor: boolean): void {
  process.env.FORCE_COLOR = hasColor ? FORCED_COLORS : DISABLED_COLORS;
}
