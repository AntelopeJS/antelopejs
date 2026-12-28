/**
 * Keeps on disk what ts-node compiles, registering it when nothing has.
 *
 * A process that runs `src` compiles every file of it before it starts, and
 * coverage makes the compiler itself several times slower. The test process,
 * its workers and their children share one folder, keyed by the compiler, its
 * options and the source.
 */
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const CACHE_FOLDER = path.resolve(
  __dirname,
  "../../node_modules/.cache/ts-node",
);

const tsNode = require("ts-node");

const service = process[tsNode.REGISTER_INSTANCE] ?? tsNode.register();
const compiler = JSON.stringify([
  tsNode.VERSION,
  service.ts.version,
  service.config.options,
]);
const compile = service.compile.bind(service);

/**
 * Leaves the entry to the process that has it open: Windows refuses the rename then.
 *
 * @param {string} entry
 * @param {string} output
 */
function save(entry, output) {
  const staged = `${entry}.${randomUUID()}`;
  try {
    fs.writeFileSync(staged, output);
    fs.renameSync(staged, entry);
  } catch {
    fs.rmSync(staged, { force: true });
  }
}

/** Hands the stack lines to Node: ts-node maps only those of the files it compiled itself. */
function mapStackLines() {
  delete Error.prepareStackTrace;
  process.setSourceMapsEnabled(true);
}

fs.mkdirSync(CACHE_FOLDER, { recursive: true });
service.compile = (code, fileName, lineOffset) => {
  const key = createHash("sha256")
    .update(JSON.stringify([compiler, fileName, lineOffset, code]))
    .digest("hex");
  const entry = path.join(CACHE_FOLDER, key);
  if (fs.existsSync(entry)) {
    return fs.readFileSync(entry, "utf8");
  }
  const output = compile(code, fileName, lineOffset);
  save(entry, output);
  return output;
};

mapStackLines();
