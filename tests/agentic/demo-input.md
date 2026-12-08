# Reproducing the isolated demo input

Use a disposable **build directory**, not your checkout or existing app data. Copy the candidate's application sources, resources, manifest/lock and build configuration into it. Do not copy `.git`, `.env*`, mailbox data, historical fixtures, host home or credentials. In that directory only:

1. Copy `tests/fixtures/agentic-demo-inbox.ts.in` from the candidate over `src/main/demo/fake-inbox.ts`. The `.in` file is the complete replacement module; its import path is relative to the destination. It has one invented incoming receipt and no sent mail, style examples or draft responses.
2. In `src/main/services/email-analyzer.ts`, replace **only** the literal contents of `const ANALYSIS_SYSTEM_PROMPT = \`…\`;` with the complete UTF-8 contents of `tests/evals/synthetic-smoke/teaching.txt`. Preserve its whitespace. The file is the reviewed teaching text, not a replacement analyzer or oracle. Reject an absent or ambiguous target, or replacement text containing a backtick or `${`.
3. Using the candidate's pinned dependencies, build and package the app offline. Exclude source maps and test/fixture/sample trees from the runtime package. Launch the packaged binary (not Vite) on isolated Xvfb with `EXO_HEADLESS=true`, `EXO_DEMO_MODE=true`, `EXO_DISABLE_PREFETCH=true`, a fresh temporary `EXO_USER_DATA_DIR` and no external networking. The CDP port is 9223; keep it internal. Confirm the file-loaded renderer contains the invented receipt.

These substitutions describe the verification fixture, not production defaults. No Gmail or inference call is required to build or check this UI. The public agentic runner, not the fixture, decides any eventual verdict.
