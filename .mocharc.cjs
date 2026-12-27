/** Windows runs one worker: with four, the tests that start a real npm time out there. */
const isParallel = process.platform !== "win32";

module.exports = {
  extension: ["ts"],
  require: ["ts-node/register"],
  timeout: 5000,
  parallel: isParallel,
  jobs: 4,
  exit: true,
};
