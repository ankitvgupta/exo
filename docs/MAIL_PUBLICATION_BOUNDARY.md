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

### Independent tooling-only receipt

Only the same-repository `capy/exo-7-publication-review` PR to `main` can
select this lane. Outside the candidate checkout, a trusted operator verifies
the actual base and head objects, the exact audited 11-path delta (all
intermediate commits included), immutable file digests, fake Git/GitHub
canaries and ordinary CLI checks. Only after they pass does the maintainer
post a success status **on that head** with context `exo/tooling-only/<base>`.
No PR-authored shell gets the maintainer credential. A different head or base
needs a fresh verification; superseding the receipt with a failure revokes it.

The scope job reads only status metadata, without checking out PR code.
A missing or untrusted receipt on the reserved branch fails closed. Other
branches and forks take the ordinary application lane; a status or a line in
a PR description cannot give them this exception. Lint, format, typecheck,
audit and the independent Git-range check still run. The tooling lane builds
and reruns fake publication checks instead of running mailbox tests or the
legacy model-driven pre-PR command. It neither emits nor accepts a `full`
marker for this scope. This workflow routing is not itself branch protection:
no settings or merge permissions are changed by it.

On this branch, `npm run pre-pr` checks the canonical repository’s public
receipt before loading dotenv or starting any application phase. A missing,
revoked or stale receipt is an error, not a reason to fall back to the live
workflow. This post-open check only consumes the receipt; it cannot create it.

A fork using the same reserved branch name can explicitly run the ordinary
application lane with `npm run pre-pr -- --application-fork`. This requires
`gh pr view` to confirm the current commit on an open cross-repository PR to
the canonical main branch. A receipt failure never triggers this fallback.
Failed application phases report the phase and exit code. Re-run the named
phase in a private environment for diagnostics; raw child logs are deliberately
not collected by this publisher.
