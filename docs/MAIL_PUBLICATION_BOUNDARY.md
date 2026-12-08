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

### Running the four private phases

Use `npm run pre-pr -- --isolated-full` from a clean checkout of the open PR
head. This command does not read host dotenv files. It checks the head/base
against the canonical PR, resolves four already running Docker containers to
their immutable IDs and executes the checked-in programs itself. It does not
import results or accept a command from an external driver.

Prepare `exo-prepr-<full-head-sha>-{analyzer,features,agentic,gmail}` with
working directory `/repo`, `--network=none`, no privileged mode, the locked
dependencies and the phase's sources from that exact head. The verifier
compares source blobs with Git before running. Keep test outputs in private
ephemeral storage. Do not mount a host home, production app data or a Docker
socket into any of these containers. Supply only the routes required below
through separately constrained local gateways; do not put real provider keys
in the app/browser or Google tokens in a model-facing container. The
`org.exo.prepr.provider=live` and `org.exo.prepr.gmail=live` labels distinguish
live provisioning from rehearsals. A label is **not** a verdict.

| Phase | What actually runs | What is checked |
| --- | --- | --- |
| Analyzer | `node --import tsx tests/evals/runner.ts --verified-synthetic` | The production analyzer, tier and Boolean oracles, with eight reviewed fictional inputs and reviewed teaching examples instead of the historical corpus. |
| Features | `node --import tsx tests/evals/feature-evals.ts --all` | Original fixtures, production generations, configured independent judge and original baseline thresholds. The model gateway must allow only the verified serialized requests and same-case generated content. |
| Agentic | `node scripts/agentic-verify.mjs --mode=verify-diff --data=demo` with the attach and diff-stdin options | The controller supplies the real, bounded Git diff, not a verdict. The genuine SDK uses browser tools against a separate, reviewed synthetic app on loopback CDP. No Gmail or unreviewed data may be reachable from the app, including through browser tools. Enforce the normal time, turn and $1.50 SDK limits. |
| Gmail | Playwright's `real-gmail` project, real account, JSON reporter, no retries | The checked-in validator reads the fresh JSON inside the guest and requires all six named tests to pass. Gateway counters can veto success for a forbidden mutation, provider dial, or incomplete cleanup. They cannot substitute for Playwright. |

Before Gmail writes, verify the configured dedicated account. Keep a private,
durable run-scoped record of the created label ID so a crash can be recovered
without deleting by prefix or guessing a name. Block send, permanent delete,
mutations to unowned messages, and provider access; never give existing
mailbox contents to the agentic verifier. A mock, a live test against a
different head, or a deny-only rehearsal is not a full pass.

Only the generated phase names, outcomes, timing, scope and commit go into
the guarded PR body. For analyzer triage the controller also keeps a local
`scripts/.agentic-runs/*-analyzer-outcomes.json`: approved fixture IDs and
valid/correct bits, or null for cases without a completed prediction. Model
text and reasons are not captured. CI checks the restricted PR's marker SHA, full mode and
PASS verdict. **CI does not rerun the private phases or independently attest
the gateway, credentials or isolation.** The operator must validate that
provisioning; intentional tampering with executables or the test environment
is outside this boundary. Ordinary non-isolated verification may expose a
live UI or diff to a model and must not be used with unverified mail.
