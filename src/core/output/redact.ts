import { createHash } from "node:crypto";

const REDACTED = "***";
const FOLDER_HASH_LENGTH = 12;

const SECRET_NAME =
  "(?:token|password|passwd|passphrase|secret|api[-_]?key|_auth|authident|_pat(?![a-z])|[-_]pwd|(?<![a-z])pass(?![a-z-]))";
const SECRET_VALUE = `(?:"[^"]*"|'[^']*'|[^\\s"'&;]+)`;
const SECRET_HEADER = "(?:(?<=-)(?:token|secret|password)|api-key)";
const AUTHORIZATION =
  "\\bauthorization:\\s*(?:(?:bearer|basic|token|digest)\\s+)?";

/**
 * Secrets in URL userinfo and query strings, flags, assignments, `config set`
 * commands, `Authorization` and token headers, and `curl -u`. Each pattern
 * keeps its first group and replaces the rest of its match. An
 * `Authorization` value that opens after a quote ends at that quote, and any
 * other at the end of its line or at a quote that opens no parameter value.
 */
const SECRET_PATTERNS = [
  /(\bhttps?:\/\/|\b[a-z][a-z0-9+.-]*:\/\/(?=[^/\s'"@]*:))[^/\s'"]+(?=@)/gi,
  new RegExp(
    `((?:^|\\s)--?[\\w-]*${SECRET_NAME}\\s+)(?!-)${SECRET_VALUE}`,
    "gi",
  ),
  new RegExp(`(${SECRET_NAME}[\\w-]*=)${SECRET_VALUE}`, "gi"),
  new RegExp(`(_auth[a-z]*\\s+)${SECRET_VALUE}`, "gi"),
  new RegExp(
    `(\\bconfig\\s+set\\s+(?:-\\S+\\s+)*[^\\s=]*${SECRET_NAME}[^\\s=]*\\s+)${SECRET_VALUE}`,
    "gi",
  ),
  /([?&](?:key|auth|sig|[\w-]*signature)=)[^\s"'&]+/gi,
  new RegExp(
    `((["'])(?:proxy-)?${AUTHORIZATION})(?:\\\\.|(?!\\2)[^\\\\\\r\\n])+`,
    "gi",
  ),
  new RegExp(
    `((?<!["'](?:proxy-)?)${AUTHORIZATION})(?:[^\\s"']|[ \\t]+(?=[^\\s"'])|"[^"\\r\\n]*"(?=\\s*(?:,|$)))+`,
    "gim",
  ),
  /(\bbearer\s+)[^\s"']+/gi,
  new RegExp(`(${SECRET_HEADER}:\\s+)[^\\s"']+`, "gi"),
  new RegExp(`(["'][\\w-]*${SECRET_HEADER}:)[^\\s"']+`, "gi"),
  /((?:^|\s)(?:-u[\s=]*|--user[\s=]+)["']?[^\s"':]+:)[^\s"']+/g,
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
 * letters, digits and `_` turned into `_`, then a hash of `key`, by default
 * the URL, which tells apart two remotes that differ only in those characters.
 * A URL holding a secret shows its redacted form, as the folder name is
 * printed in commands.
 */
export function remoteFolderName(url: string, key = url): string {
  const name = redactSecrets(url).replace(/[^a-zA-Z0-9_]/g, "_");
  const hash = createHash("sha256").update(key).digest("hex");
  return `${name}_${hash.slice(0, FOLDER_HASH_LENGTH)}`;
}
