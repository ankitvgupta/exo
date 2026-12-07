# Git and test-report publication guard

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

For a new destination ref, Git supplies no previous commit. The hook queries
only `HEAD` at the actual push URL (not the fetch URL or a cached tracking ref)
and requires that commit to exist locally. Empty, unreadable and unknown
destinations fail closed. Existing refs use the old object from Git's push
negotiation. Tags must peel to commits; tag messages, like commit messages,
are outside the path/blob check.

The local pre-PR report, automation section in the PR description and
automation comment use one generated phase/exit/duration summary. No
subprocess tails, model prose or traces are included. Malformed, duplicate or
unbounded generated sections stop the edit; existing authored prose is
preserved, not certified. CI drops raw test artifact uploads and shell output.
Prior revisions, manual uploads, arbitrary pasted prose, external review apps
and release artifacts are outside this guarantee.

**Not an end-to-end privacy certification:** this split deliberately does not
change the existing model verifier, historical evals, live Gmail tests, app
runtime, model IDs, or default full-run criterion. A raw Git diff/live UI can
still reach the legacy verifier's model before publication. Do not run that
workflow with credentials or real data on the strength of this patch. The
synthetic checks prove the Git and GitHub sinks, not a `mode=full` PASS.

### Runtime verification

The original 11-path tooling receipt was valid only for its original base
and head. This branch now includes runtime dependencies. CI does not read
that receipt, issue a new tooling receipt, or bypass the application report.
For this review the full report must identify the current head. A missing
report is a failure. The reserved local pre-pr entry refuses to run the
legacy historical/model/Gmail pipeline or publish a report on its behalf.

Hosted migration replay uses synthetic in-memory databases. Packaged smoke
uses the digest-checked invented inbox and an isolated loopback network. The
ordinary full test runner refuses unapproved fixtures. Visual regression
generates its three baseline images from the base commit with the same
invented input, Linux image and IPC data provider as the candidate. The
unchanged Playwright/axe assertions and a deliberate pixel-change control
must pass. The candidate cannot update the generated baseline, and neither
snapshots nor screenshots are uploaded. This tests the actual renderer,
preload and window, not the live data services. Partial checks do not stand
in for full application verification. Other PRs keep the ordinary workflow.
A genuine fork using the reserved branch name may explicitly select its
ordinary application run with `npm run pre-pr -- --application-fork`;
the current PR must be confirmed as cross-repository first.
