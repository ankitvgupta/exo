import { _electron as electron, expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ConfigSchema, DEFAULT_MODEL_CONFIG } from "../../src/shared/types";
import { closeApp } from "./launch-helpers";

test("local triage is opt-in and leaves the configured cloud analysis intact", async ({}, testInfo) => {
  const dataDir = testInfo.outputPath("user-data");
  await mkdir(dataDir, { recursive: true });
  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...process.env,
      NODE_ENV: "test",
      EXO_USER_DATA_DIR: dataDir,
      EXO_DEMO_MODE: "true",
      EXO_HEADLESS: "true",
      EXO_DISABLE_PREFETCH: "true",
    },
  });

  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    const provider = page.getByLabel("Provider for Email Analysis");
    const save = page.getByRole("button", { name: /^(Save Changes|Saved)$/ });
    const read = async () => {
      const response = await page.evaluate(() => window.api.settings.get());
      return z.object({ success: z.literal(true), data: ConfigSchema }).parse(response).data;
    };

    await settings.waitFor();
    expect((await read()).localAnalysisModel).toBeUndefined();
    await settings.click();
    await expect(save).toBeEnabled();
    await expect(provider).toHaveValue("anthropic");
    await expect(page.getByLabel("Model tier for Email Analysis")).toHaveValue("sonnet");
    await page.keyboard.press("Escape");
    await expect(settings).toBeVisible();

    const custom = {
      featureProviders: { analysis: "ollama-cloud", drafts: "anthropic" },
      modelConfig: { ...DEFAULT_MODEL_CONFIG, analysis: "opus", drafts: "haiku" },
      ollamaCloud: { featureModels: { analysis: "custom-cloud-model" } },
      analysisPrompt: "Prioritize messages requesting an approval.",
    };
    expect(await page.evaluate((config) => window.api.settings.set(config), custom)).toMatchObject({
      success: true,
    });
    await settings.click();
    await expect(provider).toHaveValue("ollama-cloud");
    await provider.selectOption("tev1:latest");
    expect((await read()).localAnalysisModel).toBeUndefined();
    for (const model of ["tev1:latest", "d1:2b"]) {
      await provider.selectOption(model);
      await expect(page.getByLabel("Ollama model for Email Analysis", { exact: true })).toHaveCount(
        0,
      );
      await save.click();
      await expect.poll(read).toMatchObject({ localAnalysisModel: model, ...custom });
      await page.keyboard.press("Escape");
      await settings.click();
      await expect(provider).toHaveValue(model);
    }

    await provider.selectOption("ollama-cloud");
    await expect(page.getByLabel("Ollama model for Email Analysis — custom model id")).toHaveValue(
      "custom-cloud-model",
    );
    await save.click();
    await expect.poll(async () => (await read()).localAnalysisModel).toBeUndefined();
    expect(await read()).toMatchObject(custom);
  } finally {
    await closeApp(app);
  }
});
