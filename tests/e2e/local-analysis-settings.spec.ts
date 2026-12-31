import { _electron as electron, expect, test, type TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ConfigSchema, DEFAULT_MODEL_CONFIG } from "../../src/shared/types";
import { closeApp } from "./launch-helpers";

async function launchDemo(testInfo: TestInfo, authenticated = false) {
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
      ANTHROPIC_API_KEY: "",
    },
  });
  await app.firstWindow();
  await app.evaluate(({ ipcMain }, loggedIn) => {
    ipcMain.removeHandler("agent:claude-auth-status");
    ipcMain.handle("agent:claude-auth-status", () => ({
      success: true,
      data: { cliAvailable: true, authenticated: loggedIn },
    }));
  }, authenticated);
  return app;
}

test("local request details are keyboard accessible and scoped to the model", async ({}, testInfo) => {
  const app = await launchDemo(testInfo);
  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    await settings.waitFor();
    await page.evaluate(() => window.api.settings.set({ localAnalysisModel: "d1:2b" }));
    await settings.click();
    const provider = page.getByLabel("Provider for Email Analysis");
    await expect(provider).toHaveValue("d1:2b");
    const summary = page.locator("summary").filter({ hasText: "Last local request" });
    await expect(summary).toHaveCount(0);

    const { data: progress } = z
      .object({ data: z.record(z.string(), z.unknown()) })
      .parse(await page.evaluate(() => window.api.prefetch.status()));
    await app.evaluate(({ BrowserWindow }, data) => {
      BrowserWindow.getAllWindows()[0].webContents.send("prefetch:progress", {
        ...data,
        localAnalysisCompleted: {
          model: "d1:2b",
          count: 1,
          lastRequest: {
            method: "POST",
            hostname: "127.0.0.1",
            port: 11434,
            path: "/v1/systemone",
            statusCode: 200,
            durationMs: 1250,
          },
        },
      });
    }, progress);
    await expect(summary).toContainText("1.25 s");
    const endpoint = page.getByText("POST 127.0.0.1:11434/v1/systemone", { exact: true });
    await expect(endpoint).toBeHidden();
    await summary.press("Enter");
    await expect(endpoint).toBeVisible();
    await expect(page.getByText("HTTP 200", { exact: true })).toBeVisible();
    await summary.press("Space");
    await expect(endpoint).toBeHidden();
    await provider.selectOption("tev1:latest");
    await expect(summary).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("local analysis completion belongs to the model that classified the messages", async ({}, testInfo) => {
  const app = await launchDemo(testInfo);
  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    await settings.waitFor();
    await page.evaluate(() => window.api.settings.set({ localAnalysisModel: "d1:2b" }));
    await settings.click();
    const provider = page.getByLabel("Provider for Email Analysis");
    await expect(provider).toHaveValue("d1:2b");
    const status = page.getByRole("status").filter({ hasText: "classified" });
    await expect(status).toHaveCount(0);

    const { data: progress } = z
      .object({ data: z.record(z.string(), z.unknown()) })
      .parse(await page.evaluate(() => window.api.prefetch.status()));
    await app.evaluate(({ BrowserWindow }, data) => {
      BrowserWindow.getAllWindows()[0].webContents.send("prefetch:progress", {
        ...data,
        localAnalysisCompleted: { model: "d1:2b", count: 1 },
      });
    }, progress);
    await expect(status).toHaveText("d1:2b classified 1 message locally.");
    await provider.selectOption("tev1:latest");
    await expect(status).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("OpenCode drafts use the main process key without exposing it to General", async ({}, testInfo) => {
  const app = await launchDemo(testInfo, true);
  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    const automatic = page.getByLabel("Automatically draft replies to Priority emails");
    await settings.waitFor();
    await page.evaluate(() =>
      window.api.settings.set({
        backgroundAgentProvider: "opencode",
        opencode: { enabled: true },
        localAnalysisModel: "d1:2b",
        autoDraft: { enabled: false },
      }),
    );
    await settings.click();
    await expect(automatic).toBeDisabled();
    await page.keyboard.press("Escape");
    const key = "synthetic-opencode-test-key";
    await app.evaluate((_, value) => {
      process.env.ANTHROPIC_API_KEY = value;
    }, key);
    await settings.click();
    await expect(automatic).toBeEnabled();
    await expect(automatic).not.toBeChecked();
    await automatic.check();
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    const read = () => page.evaluate(() => window.api.settings.get());
    await expect.poll(read).toMatchObject({
      success: true,
      data: { backgroundAgentProvider: "opencode", autoDraft: { enabled: true } },
    });
    expect(JSON.stringify(await read())).not.toContain(key);
  } finally {
    await closeApp(app);
  }
});

test("local triage is opt-in and leaves the configured cloud analysis intact", async ({}, testInfo) => {
  const app = await launchDemo(testInfo);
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

test("local setup keeps automatic drafts off until explicitly enabled", async ({}, testInfo) => {
  const app = await launchDemo(testInfo);
  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    const automatic = page.getByLabel("Automatically draft replies to Priority emails");
    const save = page.getByRole("button", { name: /^(Save Changes|Saved)$/ });
    const read = async () => {
      const response = await page.evaluate(() => window.api.settings.get());
      return z.object({ success: z.literal(true), data: ConfigSchema }).parse(response).data;
    };
    await settings.waitFor();
    await page.evaluate(() =>
      window.api.settings.set({ localAnalysisModel: "d1:2b", autoDraft: { enabled: false } }),
    );
    await settings.click();
    await expect(page.getByLabel("Provider for Email Analysis")).toHaveValue("d1:2b");
    await expect(automatic).not.toBeChecked();
    await expect(automatic).toBeDisabled();
    await page.getByRole("button", { name: "Prompts", exact: true }).click();
    await expect(page.getByRole("button", { name: "Rerun All Drafts" })).toBeDisabled();
    expect(await page.evaluate(() => window.api.drafts.rerunAllAgents())).toMatchObject({
      success: false,
      error: expect.stringContaining("Enable automatic drafts"),
    });
    expect(
      await page.evaluate(() => window.api.settings.setPrompts({ draftPrompt: "Keep it brief." })),
    ).toMatchObject({ success: true, data: { draftChanged: false } });
    expect((await read()).draftPrompt).toBe("Keep it brief.");
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.api.settings.set({ anthropicApiKey: "demo-only" }));
    await settings.click();
    await expect(automatic).toBeEnabled();
    await expect(automatic).not.toBeChecked();
    await automatic.check();
    expect((await read()).autoDraft?.enabled).toBe(false);
    await save.click();
    await expect
      .poll(read)
      .toMatchObject({ localAnalysisModel: "d1:2b", autoDraft: { enabled: true } });
  } finally {
    await closeApp(app);
  }
});

test("General recognizes a saved Claude login without visiting Agents", async ({}, testInfo) => {
  const app = await launchDemo(testInfo, true);
  try {
    const page = await app.firstWindow();
    const settings = page.locator("button[title='Settings']");
    await settings.waitFor();
    await page.evaluate(() =>
      window.api.settings.set({ localAnalysisModel: "d1:2b", autoDraft: { enabled: false } }),
    );
    await settings.click();
    const automatic = page.getByLabel("Automatically draft replies to Priority emails");
    await expect(automatic).toBeEnabled();
    await expect(automatic).not.toBeChecked();
    await automatic.check();
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.api.settings.get()))
      .toMatchObject({ success: true, data: { autoDraft: { enabled: true } } });
  } finally {
    await closeApp(app);
  }
});
