import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repository = "ankitvgupta/exo";
const roles = {
  "eval:analyzer": "analyzer",
  "eval:features": "features",
  "agentic-verify": "agentic",
  "real-gmail:cached": "gmail",
};

export function analyzerOutcomes(ids, bits) {
  if (
    !Buffer.isBuffer(bits) ||
    bits.length > ids.length ||
    !bits.every((byte) => byte <= 3) ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id))
  )
    throw new Error("Invalid analyzer diagnostic");
  return ids.map((id, index) =>
    index < bits.length
      ? { id, valid: Boolean(bits[index] & 2), correct: Boolean(bits[index] & 1) }
      : { id, valid: null, correct: null },
  );
}

export function analyzerCommand(command, argv) {
  // FD 3 carries one two-bit result per case. Ordinary stdout/stderr never leave the guest.
  return [
    "sh",
    "-c",
    'exec "$@" 3>&1 >/dev/null 2>&1',
    "analyzer",
    command,
    ...argv,
    "--case-status-fd=3",
  ];
}

const evalRuntime = [
  "package.json",
  "package-lock.json",
  "src/main/services/llm-service.ts",
  "src/main/services/logger.ts",
  "src/main/services/strip-quoted-content.ts",
  "src/main/user-data-override.ts",
  "src/shared/types.ts",
  "src/shared/prompt-safety.ts",
  "src/shared/strip-json-fences.ts",
];
const sourcePaths = {
  analyzer: [
    ...evalRuntime,
    "tests/evals/runner.ts",
    "tests/evals/scoring/deterministic.ts",
    "tests/evals/synthetic-smoke",
    "tests/evals/baseline.json",
    "src/main/services/email-analyzer.ts",
  ],
  features: [
    ...evalRuntime,
    "tests/evals/feature-evals.ts",
    "tests/evals/features",
    "tests/evals/feature-fixtures",
    "tests/evals/scoring/llm-judge.ts",
    "tests/evals/baselines",
    "src/main/agents/task-id.ts",
    "src/main/data-dir.ts",
    "src/main/db/index.ts",
    "src/main/db/migrations.ts",
    "src/main/db/schema.ts",
    "src/main/extensions/enrichment-store.ts",
    "src/main/services/archive-ready-analyzer.ts",
    "src/main/services/calendaring-agent.ts",
    "src/main/services/draft-generator.ts",
    "src/main/utils/address-formatting.ts",
    "src/shared/body-sanitizer.ts",
    "src/shared/utils/address-parsing.ts",
  ],
  agentic: [
    "scripts/agentic-verify.mjs",
    "scripts/agentic-verify-prompts/feature-brief.md",
    "scripts/lib/agentic-helpers.mjs",
    "scripts/lib/agentic-scope.mjs",
    "scripts/lib/learner-verifier.mjs",
    "scripts/lib/learner-observations.mjs",
  ],
  gmail: [
    "tests/real-gmail/cached-mode.spec.ts",
    "tests/real-gmail/helpers",
    "playwright.config.ts",
  ],
};

const hashFiles = `const fs=require('node:fs'), crypto=require('node:crypto');
for(const path of process.argv.slice(1)){
  const b=fs.readFileSync(path);
  console.log(crypto.createHash('sha1').update('blob '+b.length+'\\0').update(b).digest('hex'));
}`;

export function isolatedPrePr(cwd) {
  const read = (command, args) =>
    execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const git = (...args) => read("git", ["--no-replace-objects", ...args]);
  const head = git("rev-parse", "HEAD");
  const branch = git("symbolic-ref", "--short", "HEAD");
  function assertSubject() {
    const pr = JSON.parse(
      read("gh", [
        "pr",
        "view",
        branch,
        "--repo",
        repository,
        "--json",
        "number,url,state,isCrossRepository,baseRefName,baseRefOid,headRefName,headRefOid",
      ]),
    );
    if (
      !/^[a-f0-9]{40}$/.test(head) ||
      git("rev-parse", "HEAD") !== head ||
      git("status", "--porcelain", "--untracked-files=no") ||
      pr.url !== `https://github.com/${repository}/pull/${pr.number}` ||
      pr.state !== "OPEN" ||
      pr.isCrossRepository ||
      pr.baseRefName !== "main" ||
      pr.baseRefOid !== git("rev-parse", "origin/main") ||
      pr.headRefOid !== head ||
      pr.headRefName !== branch
    )
      throw new Error("PR subject changed");
    return pr.number;
  }
  const number = assertSubject();
  const workers = new Map();
  for (const [phase, role] of Object.entries(roles)) {
    const [id, state, network, privileged] = read("docker", [
      "inspect",
      "--format",
      "{{.Id}} {{.State.Running}} {{.HostConfig.NetworkMode}} {{.HostConfig.Privileged}}",
      `exo-prepr-${head}-${role}`,
    ]).split(" ");
    if (
      !/^[a-f0-9]{64}$/.test(id) ||
      state !== "true" ||
      network !== "none" ||
      privileged !== "false"
    )
      throw new Error("Expected isolated verification container");
    const routeLabel = `org.exo.prepr.${role === "gmail" ? "gmail" : "provider"}`;
    if (
      read("docker", ["inspect", "--format", `{{index .Config.Labels "${routeLabel}"}}`, id]) !==
      "live"
    )
      throw new Error("Verification container is not provisioned for a live route");
    const files = git("ls-tree", "-r", head, "--", ...sourcePaths[role])
      .split("\n")
      .map((line) => {
        const match = /^100(?:644|755) blob ([a-f0-9]{40})\t([a-zA-Z0-9_./-]+)$/.exec(line);
        if (!match) throw new Error("Unexpected source projection");
        return { path: match[2], oid: match[1] };
      });
    const actual = read("docker", [
      "exec",
      "--workdir",
      "/repo",
      id,
      "node",
      "-e",
      hashFiles,
      ...files.map((f) => f.path),
    ]);
    if (actual !== files.map((f) => f.oid).join("\n"))
      throw new Error("Verification source differs from HEAD");
    workers.set(phase, id);
  }
  return {
    head,
    number,
    assertSubject,
    run(phase, command, argv, input) {
      const id = workers.get(phase);
      if (!id) throw new Error("Unknown verification phase");
      const capture = phase === "eval:analyzer";
      const args = capture ? analyzerCommand(command, argv) : [command, ...argv];
      const result = spawnSync("docker", ["exec", "-i", "--workdir", "/repo", id, ...args], {
        cwd,
        stdio: ["pipe", capture ? "pipe" : "ignore", "ignore"],
        input,
        maxBuffer: 1024,
        timeout: 25 * 60_000,
      });
      if (capture) {
        try {
          const dir = "tests/evals/synthetic-smoke/fixtures";
          const files = git("ls-tree", "-r", "--name-only", head, "--", dir)
            .split("\n")
            .filter((path) => path.endsWith(".json"))
            .sort();
          const ids = files.map((file) => JSON.parse(git("show", `${head}:${file}`)).id);
          const cases = analyzerOutcomes(ids, result.stdout);
          const out = join(cwd, "scripts", ".agentic-runs");
          mkdirSync(out, { recursive: true, mode: 0o700 });
          const file = join(out, `${head}-${randomUUID()}-analyzer-outcomes.json`);
          writeFileSync(file, JSON.stringify({ head, exit: result.status, cases }), {
            mode: 0o600,
            flag: "wx",
          });
          console.log(`Local analyzer case outcomes: ${file}`);
        } catch {
          console.error("Local analyzer diagnostics unavailable; phase status unchanged.");
        }
      }
      return result;
    },
  };
}
