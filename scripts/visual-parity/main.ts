import { app, ipcMain } from "electron";
import { createWindow } from "./window";
import { DEMO_INBOX_EMAILS } from "./seed";
import { getConfig } from "./ipc/settings.ipc";

const id = "visual-account";
const email = "reader@example.invalid";
const messages = DEMO_INBOX_EMAILS.map((message) => ({ ...message, accountId: id }));
const settings = getConfig();
const responses: Record<string, unknown> = {
  "gmail:check-auth": { hasCredentials: true, hasTokens: true, hasLlmProvider: true },
  "sync:init": [{ accountId: id, email, isConnected: true }],
  "accounts:list": [{ id, email, isPrimary: true, isConnected: true }],
  "theme:get": { preference: "light", resolved: "light" },
  "settings:get": settings,
  "settings:get-prompts": {
    analysisPrompt: "",
    draftPrompt: "",
    archiveReadyPrompt: "",
    stylePrompt: "",
    agentDrafterPrompt: "",
  },
  "settings:get-ea": { enabled: false },
  "network:status": true,
  "network:update": true,
  "outbox:stats": { pending: 0, failed: 0 },
  "sync:get-emails": messages,
  "gmail:fetch-unread": messages,
  "sync:get-sent-emails": [],
  "compose:list-local-drafts": [],
  "compose:get-send-as-aliases": [],
  "scheduled-send:list": [],
  "scheduled-send:stats": { scheduled: 0, total: 0 },
  "snooze:list": [],
  "agent:providers": [],
  "extensions:list": [],
  "extensions:get-panels": [],
  "extensions:list-installed": [],
  "archive-ready:get-threads": [],
  "snippets:get-all": [],
  "splits:get-all": [],
  "updates:get-status": { state: "idle" },
  "updates:get-version": "0.0.0",
};

for (const [channel, data] of Object.entries(responses)) {
  ipcMain.handle(channel, () => ({ success: true, data }));
}
ipcMain.handle("settings:set", (_event, updates: Partial<typeof settings>) => {
  Object.assign(settings, updates);
  return { success: true };
});
ipcMain.handle("default-mail-app:is-default", () => false);
ipcMain.handle("default-mail-app:get-pending", () => null);

app.whenReady().then(createWindow);
