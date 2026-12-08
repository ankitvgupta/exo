/**
 * Unit tests for the eval runner components.
 *
 * Tests fixture loading, deterministic scoring logic, and baseline
 * comparison (regression detection).
 */
import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzerCommand, analyzerOutcomes } from "../../scripts/lib/isolated-pre-pr.mjs";
import { loadFixtures, runEval } from "../evals/runner";
import { scoreDeterministic, type EvalFixtureExpected } from "../evals/scoring/deterministic";
import type { AnalysisResult } from "../../src/shared/types";

test.describe("Eval fixtures", () => {
  test("records oracle mismatches separately from parse failures, without model text", async () => {
    const [first, second, third] = loadFixtures(
      fileURLToPath(new URL("../evals/synthetic-smoke/fixtures/", import.meta.url)),
    );
    let i = 0;
    const outcomes: number[] = [];
    await expect(runEval([first, second, third], {
      analyze: async () => {
        if (i++ === 0) return { needs_reply: !first.expected.needs_reply, reason: "private text" };
        if (i === 2) return { needs_reply: false, reason: "Failed to parse analysis - skipping for safety" };
        throw new Error("provider unavailable");
      },
    }, (valid, correct) => outcomes.push(Number(valid) * 2 + Number(correct)))).rejects.toThrow("provider unavailable");
    expect(analyzerOutcomes([first.id, second.id, third.id], Buffer.from(outcomes))).toEqual([
      { id: first.id, valid: true, correct: false },
      { id: second.id, valid: false, correct: !second.expected.needs_reply },
      { id: third.id, valid: null, correct: null },
    ]);
  });

  test("only the diagnostic descriptor crosses the process boundary", () => {
    const program = 'process.stdout.write("private stdout");process.stderr.write("private stderr");require("fs").writeSync(3,Buffer.from([2]));process.exitCode=1';
    const [command, ...args] = analyzerCommand(process.execPath, ["-e", program, "--"]);
    const result = spawnSync(command, args);
    expect(result.status).toBe(1);
    expect(result.stdout).toEqual(Buffer.from([2]));
    expect(result.stderr.length).toBe(0);
    expect(() => analyzerOutcomes(["case"], Buffer.from("private text"))).toThrow();
  });

  test("a provider failure cannot be scored as a completed prediction", async () => {
    await expect(
      runEval(loadFixtures(), {
        analyze: async () => {
          throw new Error("provider unavailable");
        },
      }),
    ).rejects.toThrow("provider unavailable");
  });

  test("all 8 fixtures load successfully with required fields", () => {
    const fixtures = loadFixtures();

    expect(fixtures.length).toBe(8);

    for (const f of fixtures) {
      expect(f.id).toBeTruthy();
      expect(f.description).toBeTruthy();
      expect(f.email).toBeTruthy();
      expect(f.email.id).toBeTruthy();
      expect(f.email.from).toBeTruthy();
      expect(f.email.to).toBeTruthy();
      expect(f.email.subject).toBeTruthy();
      expect(f.email.body).toBeTruthy();
      expect(typeof f.expected.needs_reply).toBe("boolean");
    }
  });
});

test.describe("Deterministic scoring", () => {
  test("full score when needs_reply matches (priority)", () => {
    const actual: AnalysisResult = {
      needs_reply: true,
      reason: "Urgent request",
    };
    const expected: EvalFixtureExpected = {
      needs_reply: true,
    };

    const result = scoreDeterministic("test-001", actual, expected);

    expect(result.score).toBe(10);
    expect(result.needs_reply_correct).toBe(true);
  });

  test("zero score when needs_reply mismatches", () => {
    const actual: AnalysisResult = {
      needs_reply: true,
      reason: "Looks important",
    };
    const expected: EvalFixtureExpected = {
      needs_reply: false,
    };

    const result = scoreDeterministic("test-002", actual, expected);

    expect(result.score).toBe(0);
    expect(result.needs_reply_correct).toBe(false);
  });

  test("full score for no-reply match", () => {
    const actual: AnalysisResult = {
      needs_reply: false,
      reason: "Newsletter",
    };
    const expected: EvalFixtureExpected = {
      needs_reply: false,
    };

    const result = scoreDeterministic("test-003", actual, expected);

    expect(result.score).toBe(10);
    expect(result.needs_reply_correct).toBe(true);
  });
});

test.describe("Baseline comparison", () => {
  test("detects regression when score drops below baseline", () => {
    // Simulate baseline with a known score
    const baselineScores: Record<string, number> = {
      "fixture-a": 10,
      "fixture-b": 10,
    };

    // Simulate current eval results
    const currentResults = [
      scoreDeterministic(
        "fixture-a",
        { needs_reply: true, reason: "ok" },
        { needs_reply: true },
      ),
      scoreDeterministic(
        "fixture-b",
        { needs_reply: false, reason: "wrong" }, // regression: expected needs_reply=true
        { needs_reply: true },
      ),
    ];

    const regressions: string[] = [];
    for (const result of currentResults) {
      if (result.fixture_id in baselineScores) {
        const baselineScore = baselineScores[result.fixture_id];
        if (result.score < baselineScore) {
          regressions.push(`${result.fixture_id}: ${result.score}/10 (was ${baselineScore}/10)`);
        }
      }
    }

    expect(regressions).toHaveLength(1);
    expect(regressions[0]).toContain("fixture-b");
    expect(regressions[0]).toContain("was 10/10");
  });
});
