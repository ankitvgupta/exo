import { expect, test } from "@playwright/test";
import { cachedGmailTitles, validateCachedGmail } from "../../scripts/lib/pre-pr-gmail-result.mjs";

const clean = {
  creates: 1,
  deletes: 1,
  outstanding: 0,
  denials: 0,
  failures: 0,
  providerDials: 0,
  calendarBlocked: 2,
};

function report(skipped = false) {
  const result = {
    projectName: "real-gmail",
    expectedStatus: skipped ? "skipped" : "passed",
    status: skipped ? "skipped" : "expected",
    results: [{ status: skipped ? "skipped" : "passed", retry: 0 }],
  };
  return {
    errors: [],
    stats: { expected: skipped ? 0 : 6, skipped: skipped ? 6 : 0, unexpected: 0, flaky: 0 },
    suites: [
      {
        specs: cachedGmailTitles.map((title: string) => ({
          title,
          file: "tests/real-gmail/cached-mode.spec.ts",
          ok: true,
          tests: [result],
        })),
      },
    ],
  };
}

test("six skipped tests cannot pass the Gmail gate even when Playwright exits zero", () => {
  expect(() => validateCachedGmail(report(true), clean)).toThrow();
});

test("policy counters can veto but cannot replace six genuine passes", () => {
  const sixPasses = report();
  expect(() => validateCachedGmail(sixPasses, clean)).not.toThrow();
  for (const violation of [{ denials: 1 }, { providerDials: 1 }, { deletes: 0, outstanding: 1 }]) {
    expect(() => validateCachedGmail(sixPasses, { ...clean, ...violation })).toThrow();
  }
});
