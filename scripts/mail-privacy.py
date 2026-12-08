"""Offline guard for new Git objects. Never emit filenames or blob contents."""

import json
import re
import subprocess
import sys
from functools import lru_cache


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)


def reject(rule: str) -> None:
    sys.exit(f"mail-privacy: blocked ({rule})")


PRIVATE = re.compile(
    r"(^|/)(\.dev-data[^/]*|\.packaged-test-data|\.agentic-runs|\.spike-runs|"
    r"\.private-test-output|test-results|playwright-report|blob-report|screenshots|"
    r"\.gstack|logs|\.pre-pr-report\.md|analysis-benchmark-results\.json|trace\.zip|debug-screenshot[^/]*\.png|"
    r"credentials\.json|tokens(?:-[^/]+)?\.json)(/|$)"
    r"|\.(eml|mbox|har|log|sqlite3?|db)(-(shm|wal|journal))?$",
    re.I,
)
FIXTURE = re.compile(
    r"^(tests/(evals/(feature-fixtures|fixtures|synthetic-smoke|proposed-contract)|fixtures)|scripts/seed-fixtures)/"
    r"|^tests/mocks/gmail-api-fixtures\.ts$"
    r"|^tests/.*-snapshots/|^docs/images/.*\.(png|jpe?g|webp|gif)$"
    r"|^src/(main/demo/fake-inbox|extensions/mail-ext-calendar/src/demo-data)\.ts$"
)
MANIFEST = ".synthetic-fixtures"


def resembles_mail(value: object) -> bool:
    if isinstance(value, list):
        return any(map(resembles_mail, value))
    if not isinstance(value, dict):
        return False
    keys = {k.lower() for k in value}
    return (
        {"threadid", "payload"} <= keys
        or ("threadid" in keys and bool(keys & {"snippet", "raw"}))
        or ("subject" in keys and bool(keys & {"from", "sender", "senderemail"})
            and bool(keys & {"body", "snippet", "bodytext", "bodyplain", "bodyhtml", "text", "html"}))
        or any(map(resembles_mail, value.values()))
    )


@lru_cache(maxsize=64)
def approved(tree: str) -> set[bytes]:
    entries = git("ls-tree", tree, "--", MANIFEST)
    if not entries:
        return set()
    return set(git("cat-file", "blob", f"{tree}:{MANIFEST}").splitlines())


def check(tree: str, changes: bytes) -> None:
    for raw_path in git("ls-tree", "-rz", "--name-only", tree).split(b"\0"):
        name = raw_path.decode("utf-8", errors="strict")
        if PRIVATE.search(name) or (name.split("/")[-1].startswith(".env")
                                    and not name.endswith(".example")):
            reject("private output path")
    items = changes.split(b"\0")
    if items[-1] or len(items) % 2 != 1:
        reject("unverifiable diff")
    for meta, path in zip(items[0:-1:2], items[1::2]):
        mode, oid = meta.split()[1], meta.split()[3].decode()
        name = path.decode("utf-8", errors="strict")
        if name == MANIFEST:
            if mode != b"100644" or int(git("cat-file", "-s", oid)) > 1_000_000:
                reject("invalid attestation manifest")
            for row in git("cat-file", "blob", oid).splitlines():
                digest, space, relative = row.partition(b" ")
                if (not space or not re.fullmatch(rb"[a-f0-9]{40}|[a-f0-9]{64}", digest)
                        or not FIXTURE.search(relative.decode("utf-8"))):
                    reject("invalid attestation entry")
            continue
        fixture = FIXTURE.search(name)
        if fixture:
            if mode not in (b"100644", b"100755") or oid.encode() + b" " + path not in approved(tree):
                reject("missing reviewed synthetic fixture digest")
            continue
        if not name.lower().endswith((".json", ".jsonl", ".ndjson")):
            continue
        if mode not in (b"100644", b"100755") or int(git("cat-file", "-s", oid)) > 16_000_000:
            reject("unverifiable JSON")
        raw = git("cat-file", "blob", oid)
        values = [raw] if name.lower().endswith(".json") else raw.splitlines()
        if any(resembles_mail(json.loads(v)) for v in values):
            reject("mail-shaped JSON outside reviewed fixtures")


DIFF = ("--raw", "-z", "--no-abbrev", "--no-renames", "--diff-filter=ACMT")


def commits(base: str, tip: str) -> None:
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        reject("shallow checkout")
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", tip):
        reject("invalid commit id")
    for rev in git("rev-list", tip, "^" + base).decode().splitlines():
        check(rev, git("diff-tree", "--root", "--diff-merges=first-parent", "-r",
                       "--no-commit-id", *DIFF, rev))


def main(args: list[str]) -> None:
    if args == ["staged"]:
        check(git("write-tree").decode().strip(), git("diff", "--cached", *DIFF))
    elif len(args) == 3 and args[0] == "range":
        commits(args[1], args[2])
    elif len(args) == 2 and args[0] == "push":
        destination_head = None
        for line in sys.stdin:
            _, tip, _, base = line.split()
            if set(tip) == {"0"}:
                continue
            tip = git("rev-parse", "--verify", f"{tip}^{{commit}}").decode().strip()
            if set(base) == {"0"}:
                if destination_head is None:
                    destination = args[1]
                    if git("ls-remote", "--get-url", "--", destination).decode().rstrip("\n") != destination:
                        reject("ambiguous push destination")
                    advertised = git("ls-remote", "--exit-code", "--", destination, "HEAD")
                    match = re.fullmatch(rb"([0-9a-f]{40}|[0-9a-f]{64})\tHEAD\n", advertised)
                    if not match:
                        reject("unknown destination history")
                    destination_head = match[1].decode()
                base = destination_head
            base = git("rev-parse", "--verify", f"{base}^{{commit}}").decode().strip()
            commits(base, tip)
    else:
        reject("expected staged, range BASE TIP, or push REMOTE")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception:
        reject("unverifiable Git input")
