const DISABLED_FLAG_VALUES = ["0", "false"];
const NO_UPDATE_CHECK_VARIABLE = "AJS_NO_UPDATE_CHECK";

export function isSet(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** Whether an environment flag is on: set, and neither `0` nor `false`. */
export function isEnabledFlag(value: string | undefined): boolean {
  return isSet(value) && !DISABLED_FLAG_VALUES.includes(value.toLowerCase());
}

/**
 * Whether `AJS_NO_UPDATE_CHECK` turns off the registry lookups whose only use
 * is to tell the user that a newer version exists.
 */
export function isUpdateCheckDisabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return isEnabledFlag(env[NO_UPDATE_CHECK_VARIABLE]?.trim());
}
