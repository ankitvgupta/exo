import { _electron as electron, expect, test } from "@playwright/test";
import { rmSync } from "node:fs";
import { closeApp } from "./launch-helpers";

test("draft style finds a rare recipient's sent examples beneath newer mail", async ({}, testInfo) => {
  const recipient = "rare@orchard.example.test";
  const profile = testInfo.outputPath("profile");
  const app = await electron.launch({
    args: ["out/main/index.js"],
    env: {
      ...process.env,
      EXO_DEMO_MODE: "true",
      EXO_DISABLE_PREFETCH: "true",
      EXO_HEADLESS: "true",
      EXO_USER_DATA_DIR: profile,
      TEST_WORKER_INDEX: "",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.api?.style?.getContext);
    await app.evaluate(({ app }, address) => {
      const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
      const { join } = process.getBuiltinModule("node:path");
      const db = new DatabaseSync(join(app.getPath("userData"), "data", "exo-demo.db"));
      try {
        db.prepare(
          `WITH RECURSIVE history(n) AS (
             VALUES(1) UNION ALL SELECT n + 1 FROM history WHERE n < 2000
           )
           INSERT INTO emails (id, thread_id, account_id, subject, from_address, to_address,
                               body, date, fetched_at, label_ids)
           SELECT 'style-' || n, 'style-' || n, 'default', 'Inventory', 'desk@example.test',
                  CASE WHEN n <= 3 OR n = 2000 THEN ? ELSE 'other@orchard.example.test' END,
                  'Please check sample-' || n || ' for the inventory.', datetime(1704067200 + n, 'unixepoch'), n,
                  CASE WHEN n = 2000 THEN '["DRAFT"]' ELSE '["SENT"]' END
           FROM history`,
        ).run(address);
      } finally {
        db.close();
      }
    }, recipient);

    const examples = await page.evaluate(async (address) => {
      const result = await window.api.style.getContext(address);
      if (!result.success) throw new Error("Draft style lookup failed");
      return result.data.match(/sample-\d+/g);
    }, recipient);
    expect(examples?.sort()).toEqual(["sample-1", "sample-2", "sample-3"]);
  } finally {
    await closeApp(app);
    rmSync(profile, { recursive: true, force: true });
  }
});
