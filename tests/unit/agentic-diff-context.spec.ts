import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAgenticDiffScope } from "../../scripts/lib/agentic-scope.mjs";

test("verification keeps changed lines without including distant unchanged examples", ({}, testInfo) => {
  const repo = testInfo.outputPath("fictional-repo");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.name", "Synthetic fixture");
  git("config", "user.email", "fixture@example.invalid");

  const lines = Array.from({ length: 18 }, (_, i) => `line ${i}`);
  lines[8] = "invented example outside either edit";
  const file = "settings.txt";
  const save = () => writeFileSync(join(repo, file), `${lines.join("\n")}\n`);
  save();
  git("add", file);
  git("commit", "--quiet", "-m", "Synthetic base");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  lines[2] = "replacement A";
  lines[15] = "replacement B";
  save();
  git("commit", "--quiet", "-am", "Synthetic edits");

  const scope = readAgenticDiffScope(repo);
  expect(scope.sha).toBe(git("rev-parse", "HEAD"));
  expect(scope.base).toBe(base);
  expect(scope.files).toBe(file);
  expect(scope.shortstat).toContain("2 insertions(+), 2 deletions(-)");
  expect(scope.patch).toContain("-line 2\n+replacement A");
  expect(scope.patch).toContain("-line 15\n+replacement B");
  expect(scope.patch).not.toContain(lines[8]);
});
