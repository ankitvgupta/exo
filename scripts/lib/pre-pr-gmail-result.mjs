import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const cachedGmailTitles = Object.freeze([
  "inbox renders seeded emails (>= 1 visible thread)",
  "opening a thread shows the message body",
  "compose button opens compose view",
  "label tag round-trip — add and remove [exo-test-{runId}] via Gmail API",
  "search returns results",
  "settings panel opens without crashing",
]);

function flatten(suites) {
  return suites.flatMap((suite) => [...suite.specs, ...flatten(suite.suites ?? [])]);
}

function check(ok) {
  if (!ok) throw new Error();
}

export function validateCachedGmail(report, stats) {
  const expected = new Set(cachedGmailTitles);
  const specs = flatten(report.suites);
  check(report.errors.length === 0 && specs.length === expected.size);
  check(
    report.stats.expected === 6 &&
      ["skipped", "flaky", "unexpected"].every((k) => report.stats[k] === 0),
  );
  for (const spec of specs) {
    check(spec.file === "tests/real-gmail/cached-mode.spec.ts" && expected.delete(spec.title));
    check(spec.ok === true && spec.tests.length === 1);
    const [test] = spec.tests;
    check(
      test.projectName === "real-gmail" &&
        test.expectedStatus === "passed" &&
        test.status === "expected",
    );
    check(
      test.results.length === 1 &&
        test.results[0].status === "passed" &&
        test.results[0].retry === 0,
    );
  }
  check(stats.creates === 1 && stats.deletes === 1 && stats.outstanding === 0);
  check(stats.denials === 0 && stats.failures === 0 && stats.providerDials === 0);
  check(Number.isSafeInteger(stats.calendarBlocked) && stats.calendarBlocked >= 0);
}

if (
  process.argv[1] === "-" ||
  (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
) {
  try {
    const report = JSON.parse(await readFile(process.argv[2], "utf8"));
    const response = await fetch("http://127.0.0.1:8181/stats", {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    check(response.ok);
    const stats = await response.json();
    validateCachedGmail(report, stats);
    console.log(`6 passed, 0 skipped; calendar GETs blocked: ${stats.calendarBlocked}`);
  } catch {
    console.error("Gmail test results or policy counters did not satisfy the full gate.");
    process.exitCode = 1;
  }
}
