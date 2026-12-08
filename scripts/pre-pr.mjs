#!/usr/bin/env node
/**
 * Pre-PR local gate.
 *
 * Runs every LLM-dependent check locally, aggregates results into a
 * single report, and injects that report into the current PR's body
 * via a marker block (gh pr edit). The CI job `verify-prepr-report`
 * fails the PR if the marker block is missing or stale (SHA mismatch),
 * so this script's run is functionally required before merge.
 *
 * Modes:
 *   default      : full run (~15 min, ~$5)
 *     1. eval suite — every feature with fixtures
 *     2. agentic-verify --mode=verify-diff
 *     3. real-gmail mode 9a (cached .dev-data)
 *   --quick      : fast iteration (~3-5 min, ~$1)
 *     - eval ONLY for features whose source dirs the diff touched
 *     - agentic-verify --mode=verify-diff (already diff-scoped)
 *     - skip real-gmail
 *   --full-sync  : default + real-gmail mode 9b (full sync test)
 *   --no-inject  : run everything but don't touch the PR body
 *   --no-comment : run everything but don't upsert the PR comment
 *
 * Output:
 *   .pre-pr-report.md         — metadata only (gitignored)
 *   <PR body>                 — marker block updated via gh (CI gate)
 *   <PR comment>              — same metadata-only summary
 *   stdout                    — progress + final verdict
 *
 * Local-only. Requires ANTHROPIC_API_KEY in .env.local or env.
 */

import { execSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { injectIntoPrBody } from "./lib/pr-body-splice.mjs";
import { upsertPrComment } from "./lib/pr-comment-upsert.mjs";
import { isNoUiSurfaceDiff } from "./lib/agentic-helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");
const REPORT_PATH = join(REPO_ROOT, ".pre-pr-report.md");
const RUNS_DIR = join(__dirname, ".agentic-runs");
const isolatedMode = process.argv.includes("--isolated-full");
let isolated;
if (isolatedMode) {
  try {
    if (process.argv.slice(2).join(" ") !== "--isolated-full") throw new Error();
    const { isolatedPrePr } = await import("./lib/isolated-pre-pr.mjs");
    isolated = isolatedPrePr(REPO_ROOT);
  } catch {
    console.error("Isolated full preflight failed; no application phases or publisher ran.");
    process.exit(1);
  }
}

function confirmedForkApplicationRun(head) {
  if (!process.argv.includes("--application-fork")) return false;
  const result = spawnSync(
    "gh",
    ["pr", "view", "--json", "url,isCrossRepository,headRefName,headRefOid,baseRefName,state"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const pr = JSON.parse(result.stdout);
  if (
    result.status !== 0 ||
    !/^https:\/\/github\.com\/ankitvgupta\/exo\/pull\/\d+$/.test(pr.url) ||
    pr.state !== "OPEN" ||
    pr.baseRefName !== "main" ||
    pr.headRefName !== "capy/exo-7-publication-review" ||
    pr.headRefOid !== head ||
    pr.isCrossRepository !== true
  )
    throw new Error();
  return true;
}

if (
  !isolated &&
  execSync("git rev-parse --abbrev-ref HEAD", { cwd: REPO_ROOT }).toString().trim() ===
    "capy/exo-7-publication-review"
) {
  try {
    const head = execSync("git rev-parse HEAD", { cwd: REPO_ROOT }).toString().trim();
    if (!confirmedForkApplicationRun(head)) {
      console.error(
        "Runtime dependencies changed: tooling receipts are not application validation. Full private verification is outstanding; no application phases or publisher ran.",
      );
      process.exit(1);
    }
  } catch {
    console.error("Fork identity could not be verified; application phases not run.");
    process.exit(1);
  }
}

// ============================================================
// .env.local loader
// ============================================================

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

if (!isolated) {
  loadEnvFile(join(REPO_ROOT, ".env.local"));
  loadEnvFile(join(REPO_ROOT, ".env"));
}

// ============================================================
// CLI
// ============================================================

const args = new Set(process.argv.slice(2));
const QUICK = args.has("--quick");
const FULL_SYNC = args.has("--full-sync");
const NO_INJECT = args.has("--no-inject");
const NO_COMMENT = Boolean(isolated) || args.has("--no-comment");

const MODE = QUICK ? "quick" : FULL_SYNC ? "full-sync" : "full";

function gitShortSha() {
  // --short=7 (not bare --short) so the length matches the CI side
  // (`${PR_HEAD_SHA:0:7}` always takes exactly 7 chars). Git's bare
  // --short uses `core.abbrev` which auto-grows beyond 7 for large
  // repos and would produce a marker that CI flags as stale.
  return execSync("git rev-parse --short=7 HEAD", { cwd: REPO_ROOT }).toString().trim();
}

function gitChangedFiles() {
  try {
    const base = execSync("git merge-base origin/main HEAD", { cwd: REPO_ROOT }).toString().trim();
    return execSync(`git diff --name-only ${base}..HEAD`, { cwd: REPO_ROOT })
      .toString()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ============================================================
// Feature → source-dir mapping (quick mode)
// ============================================================

const FEATURE_PATHS = {
  "draft-generator": [/^src\/main\/services\/draft-generator\.ts$/, /draft-generator/],
  "calendaring-agent": [/^src\/main\/services\/calendaring-agent\.ts$/, /calendaring-agent/],
  "sender-lookup": [/^src\/main\/services\/sender-lookup\.ts$/, /sender-lookup/],
  "style-profiler": [
    /^src\/main\/services\/style-profiler\.ts$/,
    /style-(profiler|indexer|inference)/,
  ],
  "archive-ready-analyzer": [/^src\/main\/services\/archive-ready-analyzer\.ts$/, /archive-ready/],
  "analysis-edit-learner": [/analysis-edit-learner/, /memory-learner/],
  "draft-edit-learner": [/draft-edit-learner/, /memory-learner/],
};

// Mirror of the FEATURES registry in tests/evals/feature-evals.ts. Kept
// in sync manually — when an eval suite lands for a TODO feature, add
// its name here. Letting a feature into the quick-mode eval list
// without scaffolding makes feature-evals throw "Unknown feature" and
// fail the eval phase with a misleading spurious failure.
const REGISTERED_FEATURES = new Set([
  "draft-generator",
  "calendaring-agent",
  "archive-ready-analyzer",
]);

function affectedFeatures(changedFiles) {
  const features = new Set();
  const skipped = new Set();
  for (const file of changedFiles) {
    for (const [feature, patterns] of Object.entries(FEATURE_PATHS)) {
      if (patterns.some((p) => p.test(file))) {
        if (REGISTERED_FEATURES.has(feature)) features.add(feature);
        else skipped.add(feature);
      }
    }
  }
  if (skipped.size > 0) {
    console.log(
      `[evals] note: diff touched feature(s) without eval scaffolding yet: ${[...skipped].join(", ")}`,
    );
  }
  return [...features];
}

// ============================================================
// Find verification metadata for the existing inconclusive-exit check only.
function findLatestVerifyReport(sinceMs) {
  if (!existsSync(RUNS_DIR)) return null;
  const candidates = readdirSync(RUNS_DIR)
    .filter((f) => f.endsWith("-verify-diff.md"))
    .map((f) => {
      const full = join(RUNS_DIR, f);
      return { file: full, mtime: statSync(full).mtimeMs };
    })
    .filter((c) => c.mtime >= sinceMs)
    .sort((a, b) => b.mtime - a.mtime);
  if (candidates.length === 0) return null;
  const md = candidates[0].file;
  const json = md.replace(/\.md$/, ".json");
  const logPath = md.replace(/\.md$/, ".log");
  return {
    md,
    json: existsSync(json) ? json : null,
    log: existsSync(logPath) ? logPath : null,
  };
}

// ============================================================
// Subprocess runner — discard child streams; retain phase status only.
// ============================================================

// Whether a diff has no UI-reachable surface for agentic-verify to drive
// (test scaffolding, build/CI scripts, docs, repo metadata, or a
// lockfile-only dependency bump) lives in agentic-helpers.mjs so it's unit
// tested. When the whole diff is in that set, agentic-verify correctly
// returns "inconclusive" (exit 3) and we treat it as a soft pass.

function runPhase(name, cmd, argv, opts = {}) {
  const start = Date.now();
  console.log(`\n──── ${name} ────`);
  console.log(`  $ ${cmd} ${argv.join(" ")}`);
  const res = isolated
    ? isolated.run(name, cmd, argv, opts.input)
    : spawnSync(cmd, argv, {
        cwd: opts.cwd ?? REPO_ROOT,
        stdio: "ignore",
        env: { ...process.env, ...(opts.env ?? {}) },
        encoding: "utf8",
      });
  const ms = Date.now() - start;
  const status = res.status ?? -1;
  console.log(`  → exit=${status} (${(ms / 1000).toFixed(1)}s)`);
  // agentic-verify exit 3 = inconclusive ("couldn't reach the
  // diff-affected flow"). For no-UI-surface diffs (tests/scripts/docs or
  // a lockfile-only dependency bump), the diff is structurally unreachable
  // from the UI, so inconclusive is the right answer and shouldn't fail
  // the gate. opts.softExits lets the caller widen `ok` for known-non-fatal
  // exit codes.
  const softExits = opts.softExits ?? [];
  const ok = status === 0 || softExits.includes(status);
  return { name, status, ms, ok };
}

// ============================================================
// Main
// ============================================================

async function agenticScope(head) {
  const { readAgenticDiffScope } = await import("./lib/agentic-scope.mjs");
  const scope = readAgenticDiffScope(REPO_ROOT);
  if (scope.sha !== head) throw new Error("Agentic diff subject changed");
  return JSON.stringify(scope);
}

async function main() {
  if (!isolated && !process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is required. Put it in .env.local (see .env.local.example).");
    process.exit(1);
  }

  const sha = isolated?.head ?? gitShortSha();
  const changed = gitChangedFiles();
  console.log(`pre-pr mode=${MODE} sha=${sha}`);
  console.log(`changed files: ${changed.length}`);

  const phases = [];

  // ============================================================
  // Phase 1 — Evals
  // ============================================================

  if (MODE === "quick") {
    const features = affectedFeatures(changed);
    if (features.length === 0) {
      console.log("\n[evals] no AI-feature files in diff — skipping eval phase");
    } else {
      console.log(`\n[evals] affected features: ${features.join(", ")}`);
      for (const feature of features) {
        phases.push(
          runPhase(`eval:${feature}`, "npx", [
            "tsx",
            "tests/evals/feature-evals.ts",
            "--feature",
            feature,
          ]),
        );
      }
    }
  } else {
    // Full / full-sync: run analyzer eval (existing) + every feature suite
    const cmd = isolated ? "node" : "npx";
    const tsx = isolated ? ["--import", "tsx"] : ["tsx"];
    phases.push(
      runPhase("eval:analyzer", cmd, [
        ...tsx,
        "tests/evals/runner.ts",
        ...(isolated ? ["--verified-synthetic"] : []),
      ]),
    );
    phases.push(runPhase("eval:features", cmd, [...tsx, "tests/evals/feature-evals.ts", "--all"]));
  }

  // ============================================================
  // Phase 2 — Agentic verify (diff-scoped)
  // ============================================================
  //
  // For no-UI-surface diffs (tests/scripts/docs or a lockfile-only
  // dependency bump), the agent has no UI-reachable code path to exercise
  // and will correctly report "inconclusive" (exit 3). We still run the
  // phase to confirm the app boots clean, but accept inconclusive as a
  // soft pass in that case so those PRs aren't blocked.
  //
  // Only this run’s local JSON can inform the existing inconclusive-exit check.
  const verifyStartMs = Date.now();
  const noUiSurface = !isolated && isNoUiSurfaceDiff(changed);
  if (noUiSurface) {
    console.log(
      `\n[agentic-verify] diff has no UI surface (tests/scripts/docs/lockfile); will accept "inconclusive" verdict.`,
    );
  }
  // Budget bump: the default $0.50 in agentic-verify.mjs is enough for shallow
  // demo-mode flows but too tight when the diff touches LLM-routing code paths
  // (llm-service, draft-generator, agent-coordinator). The agent then explores
  // real-mode flows with sender enrichment + draft generation and routinely
  // crashes mid-verification on budget exhaustion (exit 1) before it can emit
  // a verdict. $1.50 gives ~3× headroom over the worst observed run ($0.90).
  //
  // Timeout bump: the 10-min default in agentic-verify.mjs is too tight for
  // flows with built-in waits — e.g. block-sender commits via a 12s undo
  // toast and then makes several real-Gmail round-trips. A run on PR #172
  // completed the verification (filter created, email removed) but hit the
  // hard timeout before emitting its verdict (exit 124). 20 min covers the
  // observed worst case (~16 min) with headroom.
  //
  // Action budget likewise: the default 40 turns starves multi-thousand-line
  // diffs — observed a run that completed every verification probe and hit
  // error_max_turns on the turn that would have emitted the verdict JSON. 70
  // gives finish-line headroom while the dollar budget still caps spend.
  const verifyResult = runPhase(
    "agentic-verify",
    "node",
    [
      "scripts/agentic-verify.mjs",
      "--mode=verify-diff",
      "--budget-usd=1.5",
      "--timeout-ms=1200000",
      "--action-budget=70",
      ...(isolated ? ["--data=demo", "--cdp-port=9223", "--attach-cdp", "--diff-stdin"] : []),
    ],
    isolated ? { input: await agenticScope(isolated.head) } : noUiSurface ? { softExits: [3] } : {},
  );

  // Promote "inconclusive + zero anomalies + non-trivial exploration" to a
  // soft pass. Backend-only diffs (e.g. provider routing in llm-service.ts,
  // composeNewEmail in draft-generator.ts) often have no UI surface the
  // agent can drive — the agent honestly reports inconclusive even after
  // verifying the surrounding flows are healthy. Treating that as a hard
  // failure blocked legitimate Ollama-only fixes (PR #160). The action
  // floor (≥10) ensures the agent actually explored before bailing.
  if (!isolated && verifyResult.status === 3 && !verifyResult.ok && !noUiSurface) {
    const report = findLatestVerifyReport(verifyStartMs);
    if (report?.json) {
      try {
        const data = JSON.parse(readFileSync(report.json, "utf8"));
        const anomalies = Array.isArray(data.anomalies) ? data.anomalies.length : null;
        const actions = typeof data.actions === "number" ? data.actions : 0;
        if (data.verdict === "inconclusive" && anomalies === 0 && actions >= 10) {
          console.log(
            `[agentic-verify] inconclusive but 0 anomalies + ${actions} actions — accepting as soft pass (diff has no UI surface).`,
          );
          verifyResult.ok = true;
        }
      } catch {
        /* report unreadable — leave as hard fail */
      }
    }
  }
  phases.push(verifyResult);

  // ============================================================
  // Phase 3 — Real-Gmail (optional)
  // ============================================================

  if (MODE !== "quick") {
    const env = { EXO_REAL_GMAIL_TEST: "true" };
    if (MODE === "full-sync") {
      phases.push(
        runPhase(
          "real-gmail:full-sync",
          "npx",
          ["playwright", "test", "--project=real-gmail-full-sync"],
          {
            env,
          },
        ),
      );
    } else if (isolated) {
      const phase = "real-gmail:cached";
      const reportFile = `/run/private/gmail-${randomUUID()}.json`;
      const result = runPhase(phase, "env", [
        "EXO_REAL_GMAIL_TEST=true",
        `PLAYWRIGHT_JSON_OUTPUT_FILE=${reportFile}`,
        "npx",
        "--no-install",
        "playwright",
        "test",
        "--project=real-gmail",
        "--reporter=json",
        "--workers=1",
        "--retries=0",
        "--trace=off",
        "--output=/run/private/test-results",
      ]);
      if (result.ok) {
        const validation = isolated.run(
          phase,
          "node",
          ["--input-type=module", "-", reportFile],
          readFileSync(join(__dirname, "lib/pre-pr-gmail-result.mjs")),
        );
        result.status = validation.status ?? -1;
        result.ok = result.status === 0;
      }
      phases.push(result);
    } else {
      phases.push(
        runPhase("real-gmail:cached", "npx", ["playwright", "test", "--project=real-gmail"], {
          env,
        }),
      );
    }
  }

  // ============================================================
  // Aggregate report
  // ============================================================

  const allOk = phases.every((p) => p.ok);
  const verdict = allOk ? "PASS" : "FAIL";
  const reportLines = [];
  reportLines.push(`**Pre-PR verdict**: ${verdict}`);
  reportLines.push("");
  reportLines.push(`- mode: \`${MODE}\``);
  reportLines.push(`- sha: \`${sha}\``);
  if (isolated) {
    reportLines.push(
      "- Analyzer: verified fictional cases and teaching examples, not the historical corpus. Features: original fixtures, rubrics and grader.",
    );
    reportLines.push(
      "- Agentic: isolated demo app. Cached Gmail: live dedicated account, six required assertions.",
    );
  }
  reportLines.push(`- generated: ${new Date().toISOString()}`);
  reportLines.push("");
  reportLines.push("| Phase | Status | Duration |");
  reportLines.push("|---|---|---|");
  for (const p of phases) {
    const statusEmoji = p.ok ? "✅" : "❌";
    reportLines.push(
      `| ${p.name} | ${statusEmoji} exit ${p.status} | ${(p.ms / 1000).toFixed(1)}s |`,
    );
  }
  reportLines.push("");
  const report = reportLines.join("\n");
  writeFileSync(REPORT_PATH, report);
  console.log(`\nReport written to ${REPORT_PATH}`);

  let published = true;
  if (!NO_INJECT) {
    try {
      if (isolated) {
        isolated.assertSubject();
        process.env.GH_REPO = "ankitvgupta/exo";
        process.env.GH_HOST = "github.com";
      }
      const status = injectIntoPrBody({
        ...(isolated ? { prNumber: isolated.number } : {}),
        content: report,
        meta: { SHA: sha, mode: MODE },
      });
      if (isolated) {
        if (status === "no-pr") throw new Error();
        isolated.assertSubject();
      }
      if (status === "no-pr") {
        console.log(
          "No PR open for the current branch — local report only. Open the PR and re-run.",
        );
      } else {
        console.log(`PR body ${status} with the report block.`);
      }
    } catch {
      published = false;
      console.error("Failed to update PR body.");
      console.error("Local report is still valid at " + REPORT_PATH);
    }
  }

  if (!NO_COMMENT && published) {
    try {
      const result = upsertPrComment({ content: report });
      if (result.status === "no-pr") {
        console.log("No PR open — skipped comment upsert.");
      } else {
        console.log(`PR comment ${result.status}.`);
      }
    } catch {
      published = false;
      console.error("Failed to upsert PR comment.");
      console.error("PR body marker block is still the source of truth for CI.");
    }
  }

  console.log(`\nVerdict: ${verdict}`);
  process.exit(allOk && published ? 0 : 1);
}

main().catch(() => {
  console.error("pre-pr failed; no raw diagnostics published");
  process.exit(1);
});
