import assert from "node:assert/strict";
import fs from "node:fs";

const report = JSON.parse(fs.readFileSync("/tmp/result.json", "utf8"));
const results = report.suites.flatMap((file) => file.suites.flatMap((suite) => suite.specs));
assert.equal(report.errors.length, 0);
if (process.argv[2] === "control") {
  assert.equal(results.length, 1);
  const [test] = results[0].tests;
  assert.equal(test.results[0].status, "failed");
  const [error] = test.results[0].errors;
  assert.match(error.message, /pixels .*different/i);
  assert.match(error.message, /inbox-default/);
} else {
  assert.deepEqual(
    results.map((spec) => spec.title),
    ["inbox default view", "compose view (empty)", "settings panel (general tab)"],
  );
  for (const spec of results) {
    assert.equal(spec.tests.length, 1);
    assert.deepEqual(
      spec.tests[0].results.map((r) => r.status),
      ["passed"],
    );
  }
}
