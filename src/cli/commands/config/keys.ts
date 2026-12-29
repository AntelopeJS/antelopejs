import { CliError, USAGE_EXIT_CODE } from "../../../core/output";
import { isGitRepositoryUrl } from "../../git-url";

export const CONFIG_KEYS = ["git"] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

export function isConfigKey(key: string): key is ConfigKey {
  return key === "git";
}

export function invalidConfigKeyError(key: string): CliError {
  return new CliError({
    title: `Invalid configuration key '${key}'`,
    reason: `Valid keys: ${CONFIG_KEYS.join(", ")}`,
  });
}

/**
 * The usage error of a value the setting cannot hold, `undefined` when the
 * value is valid.
 */
export function invalidConfigValueError(value: string): CliError | undefined {
  if (isGitRepositoryUrl(value)) {
    return undefined;
  }
  return new CliError({
    title: `Invalid git repository URL '${value}'`,
    reason:
      "Expected an https or ssh URL, an scp-like address (git@host:org/repo.git) or an absolute path.",
    fixes: [
      "Pass a valid value, e.g. ajs config set git https://github.com/acme/interfaces.git",
    ],
    exitCode: USAGE_EXIT_CODE,
  });
}
