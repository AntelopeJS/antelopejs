import { createHash } from "node:crypto";

const REDACTED = "***";
const FOLDER_HASH_LENGTH = 12;

const SECRET_NAME =
  "(?:token|password|passwd|secret|api[-_]?key|_auth|_pat(?![a-z]))";
const SECRET_VALUE = `(?:"[^"]*"|'[^']*'|[^\\s"'&;]+)`;

/**
 * Secrets in URL userinfo and query strings, flags, assignments,
 * `Authorization` headers and `curl -u`. Each pattern keeps its first group and
 * replaces the rest of its match.
 */
const SECRET_PATTERNS = [
  /(\bhttps?:\/\/|\b[a-z][a-z0-9+.-]*:\/\/(?=[^/\s'"@]*:))[^/\s'"]+(?=@)/gi,
  new RegExp(
    `((?:^|\\s)--?[\\w-]*${SECRET_NAME}\\s+)(?!-)${SECRET_VALUE}`,
    "gi",
  ),
  new RegExp(`(${SECRET_NAME}[\\w-]*=)${SECRET_VALUE}`, "gi"),
  new RegExp(`(_auth[a-z]*\\s+)${SECRET_VALUE}`, "gi"),
  /([?&](?:key|auth|sig|signature)=)[^\s"'&]+/gi,
  /(\bauthorization:\s*(?:(?:bearer|basic|token)\s+)?|\bbearer\s+)[^\s"']+/gi,
  /((?:^|\s)(?:-u|--user)[\s=]+["']?[^\s"':]+:)[^\s"']+/g,
];

/**
 * `text` with each token or password it holds in a URL or a command replaced
 * by `***`.
 */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (redacted, pattern) => redacted.replace(pattern, `$1${REDACTED}`),
    text,
  );
}

/**
 * The cache folder of a git remote: its URL with every character other than
 * letters, digits and `_` turned into `_`. A URL holding a secret is named by
 * its redacted form and a hash, as the folder name is printed in commands.
 */
export function remoteFolderName(url: string): string {
  const shown = redactSecrets(url);
  const name = shown.replace(/[^a-zA-Z0-9_]/g, "_");
  if (shown === url) {
    return name;
  }
  const hash = createHash("sha256").update(url).digest("hex");
  return `${name}_${hash.slice(0, FOLDER_HASH_LENGTH)}`;
}
