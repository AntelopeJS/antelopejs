import { saveEnvironment } from "./environment";

const HOME_VARIABLES = ["HOME", "USERPROFILE"] as const;

/**
 * Points `os.homedir()` at `home`, which reads `HOME` on POSIX and
 * `USERPROFILE` on Windows, and returns the function that restores both.
 */
export function redirectHome(home: string): () => void {
  const restore = saveEnvironment(HOME_VARIABLES);
  for (const key of HOME_VARIABLES) {
    process.env[key] = home;
  }
  return restore;
}
