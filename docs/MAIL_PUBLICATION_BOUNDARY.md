# Offline Git and test-report publication guard

This patch is reviewable without credentials, a mailbox or a model. Run
`python3 scripts/test-mail-privacy.py` for the synthetic integration checks.
They build temporary Git repos and replace every external pre-PR child,
including `gh`, with a local stub. No check creates an actual PR or contacts
a provider. Installing the hooks in an existing checkout is a separate
operation: chain them into existing hooks or use
`git config --local core.hooksPath .githooks` in a trusted, isolated clone.

The local hooks check staged blobs and outgoing commits, including commits
later deleted at tip. Denied names cannot be inherited in new trees. New or
changed protected fixtures need an explicit `<blob-id> <path>` entry in a
staged `.synthetic-fixtures` manifest after review of their synthetic origin;
never bulk-attest unknown data. The PR backstop is after upload, not a
substitute for the local pre-push check.

The local pre-PR report, automation section in the PR description and
automation comment use one generated phase/exit/duration summary. No
subprocess tails, model prose or traces are included. Malformed, duplicate or
unbounded generated sections stop the edit; existing authored prose is
preserved, not certified. CI drops raw test artifact uploads, shell output and
Actions command-file writes from shell steps. The apt cache is saved before
the tests start. Ordinary build/test commands still run on GitHub-hosted
runners; the application jobs do not receive Gmail or model credentials.
This guards accidental publication, not network activity by hostile code.
Prior revisions, manual uploads, arbitrary pasted prose, external review apps
and release artifacts are outside this guarantee.

**Not an end-to-end privacy certification:** this split deliberately does not
change the existing model verifier, historical evals, live Gmail tests, app
runtime, model IDs, or default full-run criterion. A raw Git diff/live UI can
still reach the legacy verifier's model before publication. Do not run that
workflow with credentials or real data on the strength of this patch. The
synthetic checks prove the Git and GitHub sinks, not a `mode=full` PASS.
