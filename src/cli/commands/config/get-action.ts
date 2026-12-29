import { getProcessUi, writeData, type Ui } from "../../../core/output";
import { readUserConfig } from "../../common";
import { invalidConfigKeyError, isConfigKey } from "./keys";

interface GetOptions {
  json?: boolean;
}

function renderValue(key: string, value: string, ui: Ui): void {
  if (!value) {
    ui.message("info", `${key} is not set`);
    return;
  }
  ui.value(value);
}

async function getConfigValue(
  key: string,
  options: GetOptions,
  ui: Ui,
): Promise<void> {
  if (!isConfigKey(key)) {
    throw invalidConfigKeyError(key);
  }
  const config = await readUserConfig();
  const value = config.git;
  writeData(ui, {
    data: value,
    isJson: options.json,
    render: (target) => renderValue(key, value, target),
  });
}

export function getConfigAction(ui: Ui = getProcessUi()) {
  return (key: string, options: GetOptions) => getConfigValue(key, options, ui);
}
