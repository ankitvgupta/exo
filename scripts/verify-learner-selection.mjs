import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readSync, rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { challenge, observations } from "./lib/learner-observations.mjs";

const specFile = "tests/unit/learner-model-selection.spec.ts";

function readChallenge() {
  const buf = Buffer.alloc(256);
  let size = 0;
  while (size < buf.length) {
    const read = readSync(0, buf, size, buf.length - size);
    if (read === 0) break;
    size += read;
  }
  const text = buf.toString("utf8", 0, size);
  if (size === buf.length || !/^[\x20-\x7e]+\n$/.test(text)) throw new Error();
  return challenge.parse(JSON.parse(text));
}

function readObservation(spec) {
  if (!spec.ok || spec.file !== specFile || spec.tests.length !== 1) throw new Error();
  const [test] = spec.tests;
  if (test.projectName !== "unit" || test.status !== "expected" || test.results.length !== 1)
    throw new Error();
  const [attempt] = test.results;
  if (
    attempt.status !== "passed" ||
    attempt.retry !== 0 ||
    attempt.errors.length ||
    attempt.attachments.length !== 1
  ) {
    throw new Error();
  }
  const [artifact] = attempt.attachments;
  if (artifact.name !== "learner-observation" || artifact.contentType !== "application/json")
    throw new Error();
  return JSON.parse(Buffer.from(artifact.body, "base64").toString("utf8"));
}

function run() {
  if (
    process.argv.length !== 2 ||
    process.platform !== "linux" ||
    process.getuid() === 0 ||
    Object.values(networkInterfaces())
      .flat()
      .some((address) => !address.internal)
  )
    throw new Error();

  const request = readChallenge();
  if (readFileSync("/run/exo-verify/head", "utf8") !== request.head + "\n") throw new Error();
  const root = fileURLToPath(new URL("../", import.meta.url));
  const home = mkdtempSync("/tmp/exo-learner-");
  try {
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "--project=unit",
        "--workers=1",
        "--retries=0",
        "--reporter=json",
        `--output=${home}/results`,
        specFile,
      ],
      {
        cwd: root,
        env: {
          CI: "1",
          HOME: home,
          TMPDIR: home,
          EXO_USER_DATA_DIR: `${home}/data`,
          EXO_DEMO_MODE: "true",
          PLAYWRIGHT_JSON_OUTPUT_FILE: `${home}/report.json`,
        },
        stdio: "ignore",
        timeout: 45_000,
      },
    );
    if (result.error || result.status !== 0) throw new Error();
    const report = JSON.parse(readFileSync(`${home}/report.json`, "utf8"));
    const { expected, unexpected, skipped, flaky } = report.stats;
    if (
      expected !== 4 ||
      unexpected !== 0 ||
      skipped !== 0 ||
      flaky !== 0 ||
      report.errors.length
    ) {
      throw new Error();
    }
    if (report.suites.length !== 1 || report.suites[0].file !== specFile) throw new Error();
    const sites = observations.parse(report.suites[0].specs.map(readObservation));
    return { ...request, sites };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

try {
  process.stdout.write(JSON.stringify(run()) + "\n");
} catch {
  process.exitCode = 1;
}
