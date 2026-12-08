"""Synthetic, network-free integration checks for both publication boundaries."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CANARY = "synthetic-private-needle"


class PrivacyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {"PATH": os.environ["PATH"], "HOME": str(self.root)}
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Synthetic test")
        self.git("commit", "--allow-empty", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD")
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")

    def invoke(self, *args, stdin=None):
        return subprocess.run(args, cwd=self.root, env=self.env, text=True,
                              input=stdin, capture_output=True)

    def git(self, *args):
        result = self.invoke("git", *args)
        self.assertEqual(result.returncode, 0)
        return result.stdout.strip()

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def guard(self, expected, *args, stdin=None):
        result = self.invoke(sys.executable, ROOT / "scripts/mail-privacy.py", *args, stdin=stdin)
        self.assertEqual(result.returncode, expected)
        self.assertNotIn(CANARY, result.stdout + result.stderr)

    def test_snapshot_boundaries(self):
        path = f".dev-data/{CANARY}.txt"
        self.write(path, CANARY)
        self.guard(0, "staged")
        self.git("add", "-f", path)
        self.guard(1, "staged")
        self.git("commit", "-qm", "intermediate")
        self.git("rm", "-q", path)
        self.git("commit", "-qm", "cleanup")
        tip = self.git("rev-parse", "HEAD")
        self.guard(1, "push", "origin", stdin=f"local {tip} remote {'0' * 40}\n")
        self.guard(1, "range", self.base, tip)

    def test_new_push_uses_actual_destination(self):
        destination = str(self.root / "receiver.git")
        self.git("clone", "--bare", ".", destination)
        self.git("remote", "add", "source", str(self.root))
        self.git("remote", "set-url", "--push", "source", destination)
        self.git("tag", "-a", "example", "-m", "synthetic tag")
        (self.root / "scripts").mkdir()
        shutil.copyfile(ROOT / "scripts/mail-privacy.py", self.root / "scripts/mail-privacy.py")
        def push(ref, url=destination, expected=0):
            oid = self.git("rev-parse", ref)
            result = self.invoke("sh", ROOT / ".githooks/pre-push", "source", url,
                                 stdin=f"local {oid} remote {'0' * 40}\n")
            self.assertEqual(result.returncode, expected)
            self.assertNotIn(CANARY, result.stdout + result.stderr)
        push("example")
        self.git("init", "--bare", "empty.git")
        push("HEAD", str(self.root / "empty.git"), 1)
        self.write(".dev-data/test.txt", CANARY)
        self.git("add", "-f", ".dev-data/test.txt")
        self.git("commit", "-qm", "private intermediate")
        self.git("rm", ".dev-data/test.txt")
        self.git("commit", "-qm", "clean tip")
        self.git("update-ref", "refs/remotes/source/main", self.git("rev-parse", "HEAD"))
        self.git("symbolic-ref", "refs/remotes/source/HEAD", "refs/remotes/source/main")
        push("HEAD", expected=1)

    def test_index_not_worktree_and_reviewed_fixture(self):
        name = "tests/fixtures/example.json"
        mail = json.dumps({"threadId": "invented", "snippet": CANARY})
        self.write("data.json", mail)
        self.git("add", "data.json")
        self.write("data.json", "{}")
        self.guard(1, "staged")
        self.git("add", "data.json")
        self.write(name, mail)
        self.git("add", name)
        self.guard(1, "staged")
        self.write(".synthetic-fixtures", self.git("rev-parse", ":" + name) + " " + name + "\n")
        self.git("add", ".synthetic-fixtures")
        self.guard(0, "staged")
        self.write(name, "{}")
        self.git("add", name)
        self.guard(1, "staged")

    def test_inherited_private_path_cannot_reenter_a_new_snapshot(self):
        path = ".dev-data/invented.txt"
        self.write(path, CANARY)
        self.git("add", "-f", path)
        self.git("commit", "-qm", "synthetic base")
        base = self.git("rev-parse", "HEAD")
        self.write("note.txt", "ordinary change")
        self.git("add", "note.txt")
        self.guard(1, "staged")
        self.git("commit", "-qm", "inherits private path")
        self.guard(1, "range", base, self.git("rev-parse", "HEAD"))
        self.git("rm", "-q", path)
        self.guard(0, "staged")

    def test_prepr_sinks_on_failure(self):
        for file in ["scripts/pre-pr.mjs", "scripts/lib/agentic-helpers.mjs",
                     "scripts/lib/pr-body-splice.mjs", "scripts/lib/pr-comment-upsert.mjs"]:
            dest = self.root / file
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / file, dest)
        self.write("scripts/agentic-verify.mjs", f"console.error('{CANARY}');")
        self.write("scripts/.agentic-runs/test-verify-diff.md", CANARY)
        self.write("scripts/.agentic-runs/test-verify-diff.log", CANARY)
        self.write("bin/npx", f"#!/bin/sh\necho {CANARY} >&2\nexit 1\n").chmod(0o755)
        self.write("bin/gh", """#!/bin/sh
case "$*" in
  'pr view --json url,isCrossRepository,headRefName,headRefOid,baseRefName,state') cat fork-pr ;;
  'pr view --json number --jq .number') echo 1 ;;
  'pr view 1 --json body --jq .body') if test -f old-body; then cat old-body; else echo 'Authored description'; fi ;;
  'pr edit 1 --body-file -') cat > mock-body ;;
  'repo view --json nameWithOwner') echo '{"nameWithOwner":"synthetic/test"}' ;;
  *'comments?per_page='*) if test -f mock-comment; then
    echo '[{"id":1,"body":"<!-- AGENTIC-VERIFY-COMMENT -->"}]'
    else echo '[]'; fi ;;
  *'--method POST'*|*'--method PATCH'*) cat > mock-comment; echo '{"id":1}' ;;
  *) exit 2 ;;
esac
""").chmod(0o755)
        self.env.update(PATH=str(self.root / "bin") + ":" + self.env["PATH"],
                        ANTHROPIC_API_KEY="synthetic")
        result = self.invoke("node", "scripts/pre-pr.mjs")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn(CANARY, result.stdout + result.stderr)
        for file in ["mock-body", "mock-comment", ".pre-pr-report.md"]:
            content = (self.root / file).read_text()
            self.assertNotIn(CANARY, content)
            self.assertIn("**Pre-PR verdict**: FAIL", content)
            self.assertIn("real-gmail:cached", content)
        self.write("bin/npx", f"#!/bin/sh\necho {CANARY}\n")
        self.write("old-body", "Authored description  \n\nPlain PRE-PR-REPORT-START reference.\n"
                   "<!-- PRE-PR-REPORT-START SHA=baaa123 mode=full -->\n"
                   + CANARY + "\n<!-- PRE-PR-REPORT-END -->\n\nAuthored footer\n")
        result = self.invoke("node", "scripts/pre-pr.mjs")
        self.assertEqual(result.returncode, 0)
        self.assertNotIn(CANARY, result.stdout + result.stderr)
        for file in ["mock-body", "mock-comment", ".pre-pr-report.md"]:
            content = (self.root / file).read_text()
            self.assertIn("**Pre-PR verdict**: PASS", content)
            self.assertNotIn(CANARY, content)
        self.assertTrue((self.root / "mock-body").read_text().startswith("Authored description  \n\n"))
        self.assertTrue((self.root / "mock-body").read_text().endswith("\n\nAuthored footer\n"))
        for old in ["<!-- PRE-PR-REPORT-END -->", "**Pre-PR verdict**: FAIL",
                    "<!-- PRE-PR-REPORT-START SHA=baaa123 mode=full -->\n" * 2]:
            self.write("old-body", old + "\n" + CANARY)
            self.write("mock-body", "not-written")
            self.write("mock-comment", "not-written")
            result = self.invoke("node", "scripts/pre-pr.mjs")
            self.assertEqual(result.returncode, 1)
            self.assertNotIn(CANARY, result.stdout + result.stderr)
            self.assertEqual((self.root / "mock-body").read_text(), "not-written")
            self.assertEqual((self.root / "mock-comment").read_text(), "not-written")

        branch = "capy/exo-7-publication-review"
        self.git("switch", "-qc", branch)
        pr = {"url": "https://github.com/ankitvgupta/exo/pull/42", "state": "OPEN",
              "baseRefName": "main", "headRefName": branch, "headRefOid": self.base}
        self.write("old-body", "Authored prose")
        for fork, code in [(False, 1), (True, 0)]:
            self.write("fork-pr", json.dumps(dict(pr, isCrossRepository=fork)))
            result = self.invoke("node", "scripts/pre-pr.mjs", "--application-fork")
            self.assertEqual(result.returncode, code)
    def test_reserved_branch_never_runs_application_prepr(self):
        self.git("switch", "-qc", "capy/exo-7-publication-review")
        head = self.git("rev-parse", "HEAD")
        for file in ["scripts/pre-pr.mjs", "scripts/lib/agentic-helpers.mjs",
                     "scripts/lib/pr-body-splice.mjs", "scripts/lib/pr-comment-upsert.mjs"]:
            dest = self.root / file
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / file, dest)
        # Reading either of these directories as a dotenv file would throw.
        (self.root / ".env").mkdir()
        (self.root / ".env.local").mkdir()
        self.write("stub.mjs", """
import {readFileSync} from "node:fs";
globalThis.fetch = async url => {
  const prefix = "https://api.github.com/repos/ankitvgupta/exo/";
  if (url === prefix + "git/ref/heads/main") return Response.json({object:{sha:process.env.BASE}});
  if (url === prefix + "commits/" + process.env.HEAD + "/statuses?per_page=100")
    return Response.json(JSON.parse(readFileSync("statuses")));
  throw Error("unexpected destination");
};
""")
        self.env.update(BASE=self.base, HEAD=head)
        receipt = {"id": 1, "context": f"exo/tooling-only/{self.base}", "state": "success",
                   "description": f"tooling-only head={head}", "creator": {"id": 5473865}}
        for rows, code in [([], 1), ([receipt], 1),
                           ([receipt, dict(receipt, id=2, state="failure")], 1),
                           ([dict(receipt, creator={"id": 1})], 1)]:
            self.write("statuses", json.dumps(rows))
            result = self.invoke("node", "--import", "./stub.mjs", "scripts/pre-pr.mjs")
            self.assertEqual(result.returncode, code)
            self.assertFalse((self.root / ".pre-pr-report.md").exists())

    def test_isolated_full_rejects_unsafe_network_and_wrong_runner_before_phases(self):
        branch = "capy/exo-7-publication-review"
        self.git("switch", "-qc", branch)
        for file in ["scripts/pre-pr.mjs", "scripts/lib/agentic-helpers.mjs",
                     "scripts/lib/isolated-pre-pr.mjs", "scripts/lib/pr-body-splice.mjs",
                     "scripts/lib/pr-comment-upsert.mjs"]:
            dest = self.root / file
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / file, dest)
        self.write("tests/evals/runner.ts", "export const checked = true;\n")
        self.git("add", "scripts", "tests")
        self.git("commit", "-qm", "synthetic phase entry point")
        head = self.git("rev-parse", "HEAD")
        self.write("pr", json.dumps({"number": 42, "url": "https://github.com/ankitvgupta/exo/pull/42",
                   "state": "OPEN", "baseRefName": "main", "baseRefOid": self.base,
                   "headRefName": branch, "headRefOid": head, "isCrossRepository": False}))
        self.write("bin/gh", '#!/bin/sh\ncat pr\n').chmod(0o755)
        self.write("bin/docker", '#!/bin/sh\ncase "$*" in *Config.Labels*) echo live; exit;; esac\ncase "$1" in\n'
                   f'inspect) echo "{"a"*64} true $NETWORK false";;\n'
                   'exec) case "$*" in *"node -e "*) echo bad-source;; *) touch phase-ran;; esac;;\nesac\n').chmod(0o755)
        self.env["PATH"] = str(self.root / "bin") + os.pathsep + self.env["PATH"]
        (self.root / ".env.local").mkdir()
        for network, flags in [("bridge", []), ("none", []), ("none", ["--quick"])]:
            self.env["NETWORK"] = network
            run = self.invoke("node", "scripts/pre-pr.mjs", "--isolated-full", *flags)
            self.assertEqual(run.returncode, 1)
            self.assertIn("no application phases or publisher", run.stderr)
            self.assertFalse((self.root / "phase-ran").exists())
            self.assertFalse((self.root / ".pre-pr-report.md").exists())

    def test_ci_publishes_status_only(self):
        handles = ["GITHUB_STEP_SUMMARY", "GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE"]
        for key in handles:
            self.env[key] = str(self.write(key, "untouched"))
        self.write("child.sh", f"echo {CANARY}\necho {CANARY} >&2\n" +
                   "".join(f'echo {CANARY} >> "${key}"\n' for key in handles) + "exit 9\n")
        step = self.write("synthetic.sh", 'bash child.sh\n')
        result = self.invoke("bash", ROOT / ".github/quiet-ci.sh", step)
        self.assertEqual(result.returncode, 9)
        self.assertEqual(result.stdout + result.stderr, "")
        for key in handles:
            self.assertEqual(Path(self.env[key]).read_text(), "untouched")
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("shell: bash .github/quiet-ci.sh {0}", workflow)
        self.assertNotIn("upload-artifact", workflow)
        self.assertNotIn("uses: actions/cache@", workflow)
        self.assertLess(workflow.index("uses: actions/cache/save@"), workflow.index("run: ./scripts/run-tests.sh"))


if __name__ == "__main__":
    unittest.main()
