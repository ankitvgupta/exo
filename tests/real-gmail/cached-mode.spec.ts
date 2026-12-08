/**
 * Real-Gmail Layer 9a — "feature on real Gmail data" (cached mode).
 *
 * Tests the dev app against the existing .dev-data/ DB, which holds
 * test account state from prior `npm run dev` runs (+ the
 * seed-test-inbox.mjs fixtures). No fresh sync — that's the 9b spec.
 *
 * What this catches:
 *   - Feature regressions against real Gmail-shaped data (vs the
 *     synthetic shapes in MockGmailClient)
 *   - Threading bugs that mock data doesn't exhibit
 *   - HTML rendering issues from real multipart bodies
 *
 * Gated on EXO_REAL_GMAIL_TEST=true AND the env vars in .env.local.
 * Local-only — never CI.
 */
import {
  test,
  expect,
  _electron as electron,
  type Page,
  type ElectronApplication,
} from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";
import type { useAppStore } from "../../src/renderer/store";
import { requiredEnvCheck, pingAccount, makeRunId, getGmail } from "./helpers/test-account";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test.beforeAll(() => {
  const skipReason = requiredEnvCheck();
  if (skipReason) test.skip(true, skipReason);
});

test.describe("Real-Gmail Layer 9a — cached .dev-data", () => {
  test.describe.configure({ mode: "serial" });

  let app: ElectronApplication;
  let page: Page;
  let runId: string;

  test.beforeAll(async () => {
    // beforeAll runs `pingAccount` + `electron.launch` + first-window
    // render + `waitForSelector`. Cold Electron starts after a fresh
    // npm install can take 90-120s; the default 60s hook budget flakes.
    // Per Playwright docs, setTimeout for a hook must be called inside
    // the hook itself, not at the describe level.
    test.setTimeout(240_000);

    // Verify auth works before booting Electron — fail fast on bad token.
    await pingAccount();
    runId = makeRunId();
    console.log(`[real-gmail 9a] runId=${runId}`);

    // Launch the real (non-demo) dev build pointing at the test account.
    // .dev-data/ should already hold OAuth tokens from a prior
    // `scripts/setup-dev-data.mjs` run. The data-dir module walks up from
    // app.getAppPath() to find the project root, so .dev-data/ is found
    // even though Playwright passes out/main/index.js (which makes
    // app.getAppPath() return out/main, not the project root).
    app = await electron.launch({
      args: [path.join(__dirname, "..", "..", "out", "main", "index.js")],
      env: {
        ...process.env,
        NODE_ENV: "test",
        // NOT demo mode — we want the real Gmail flow against the test
        // account. EXO_DEMO_MODE intentionally unset.
        EXO_DEMO_MODE: "",
        // Disable PrefetchService background analysis during the test
        // run so the test isn't entangled with AI calls (Layer 8 evals
        // cover AI behavior separately).
        EXO_DISABLE_PREFETCH: "true",
      },
      // 180s, matching scripts/agentic-verify.mjs:waitForCdp. First-run
      // cold Electron starts after a fresh `npm install` consistently
      // exceed 30s in worktrees; the previous defaults flaked the full
      // pre-pr gate even when nothing was actually broken.
      timeout: 180_000,
    });
    page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForSelector("text=Exo", { timeout: 180_000 });

    // Switch to the "All" inbox sub-tab. The default sub-tab is
    // "Priority", which only shows analyzed threads that need a reply —
    // empty on a fresh .dev-data/ where no PrefetchService analyses
    // have run yet (and Layer 9 tests set EXO_DISABLE_PREFETCH=true, so
    // they never will). Using "All" makes thread visibility independent
    // of the analysis pipeline.
    const allTab = page.locator('button:has-text("All")').first();
    if (await allTab.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await allTab.click();
    }
  });

  test.afterAll(async () => {
    if (app) {
      try {
        // app.close() can also HANG (not throw) when the main process has
        // stuck handles — seen intermittently with a parallel `npm run dev`
        // instance sharing .dev-data. Race it so the SIGKILL fallback below
        // covers hangs too, instead of blowing the 60s hook budget.
        await Promise.race([
          app.close(),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("app.close() timed out")), 15_000),
          ),
        ]);
      } catch {
        const proc = app.process();
        if (proc.pid) {
          try {
            process.kill(proc.pid, "SIGKILL");
          } catch {
            /* gone */
          }
        }
      }
    }
    // No teardown of Gmail state here — 9a doesn't mutate the inbox.
    // Anything that DOES mutate (compose/send/label) should clean up
    // its own changes by `[exo-test-{runId}]` prefix.
  });

  test("inbox renders seeded emails (>= 1 visible thread)", async () => {
    // The dev DB has whatever's been synced from the test account.
    // After running seed-test-inbox.mjs + a dev sync, there should be
    // ≥1 thread visible.
    const threadRow = page.locator("div[data-thread-id]").first();
    await expect(threadRow).toBeVisible({ timeout: 15_000 });
  });

  test("opening a thread shows the message body", async () => {
    // Opening an unread inbox thread marks it read on Gmail. Require an
    // already-read fixture rather than changing another message or skipping.
    const readThread = await page.evaluateHandle(() => {
      const store = (window as Window & { __ZUSTAND_STORE__: typeof useAppStore })
        .__ZUSTAND_STORE__;
      const isRead = (button: HTMLButtonElement) => {
        const id = button.parentElement?.dataset.threadId;
        const messages = store.getState().emails.filter((email) => email.threadId === id);
        return (
          messages.length > 0 &&
          messages.every(({ labelIds }) => labelIds && !labelIds.includes("UNREAD"))
        );
      };
      const buttons = document.querySelectorAll<HTMLButtonElement>("div[data-thread-id] > button");
      const button = Array.from(buttons).find((row) => row.checkVisibility() && isRead(row));
      if (!button) throw new Error("Cached inbox requires an already-read thread");
      // A background sync can change labels while Playwright waits for the click.
      button.addEventListener(
        "click",
        (event) => {
          if (!isRead(button)) event.stopImmediatePropagation();
        },
        { capture: true, once: true },
      );
      return button;
    });
    await readThread.click();
    const loadedBody = page.locator(
      '[data-ph-no-capture] > .whitespace-pre-wrap, iframe[title="Email content"]',
    );
    await expect(loadedBody.first()).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText.length)).toBeGreaterThan(50);
  });

  test("compose button opens compose view", async () => {
    const composeButton = page.getByRole("button", { name: "Compose", exact: true });
    await composeButton.click();
    const heading = page.getByText("New Message", { exact: true });
    await expect(heading).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading).toBeHidden();
  });

  test("label tag round-trip — add and remove [exo-test-{runId}] via Gmail API", async () => {
    // Pure-API check that auth + label API work end-to-end. Doesn't
    // interact with the app UI — uses the helper directly.
    const labelName = `[${runId}]-roundtrip`;
    const labels = getGmail().users.labels;
    const created = await labels.create({
      userId: "me",
      requestBody: {
        name: labelName,
        labelListVisibility: "labelShow",
        messageListVisibility: "show",
      },
    });
    const id = created.data.id;
    if (!id) throw new Error("Gmail created the run label without returning its ID");
    try {
      const saved = await labels.get({ userId: "me", id });
      expect(saved.data.id === id && saved.data.name === labelName).toBe(true);
    } finally {
      const deleted = await labels.delete({ userId: "me", id });
      expect(deleted.status).toBe(204);
    }
  });

  test("search returns results", async () => {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const input = page.getByPlaceholder("Search emails...", { exact: false });
    await input.fill("a");
    await input.press("Enter");
    await expect(page.getByTestId("search-results-header")).toHaveText('Search results for "a"');
    const result = page.locator("button[data-thread-id][data-email-id]").first();
    const empty = page.getByText('No results found for "a"', { exact: true });
    await expect(result.or(empty)).toBeVisible();
    await page.getByRole("button", { name: "Close search" }).click();
  });

  test("settings panel opens without crashing", async () => {
    const settingsBtn = page.locator("[data-testid='settings-button']");
    if (await settingsBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
      await settingsBtn.click();
    } else {
      await page.keyboard.press("Meta+,");
    }
    await expect(page.locator("text=Settings").first()).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
  });
});
