import { test, expect } from "@playwright/test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { build } from "vite";

test("Gmail, fallback userinfo and Calendar use the configured token on their versioned endpoints", async () => {
  const dir = await mkdtemp(join(tmpdir(), "exo-google-clients-"));
  const previousNodeEnv = process.env.NODE_ENV;
  const sendAs = "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs";
  const profile = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
  const userinfo = "https://www.googleapis.com/oauth2/v2/userinfo";
  const calendars = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
  const requests: { method: string; url: string; usesTestToken: boolean }[] = [];
  const server = setupServer(
    http.get(sendAs, () => HttpResponse.json({ sendAs: [] })),
    http.get(profile, () => HttpResponse.json({ emailAddress: "sample@example.invalid" })),
    http.get(userinfo, () => HttpResponse.json({ name: "Invented Profile" })),
    http.get(calendars, () => HttpResponse.json({ items: [{ id: "invented-calendar" }] })),
  );
  server.events.on("request:start", ({ request }) => {
    const { origin, pathname } = new URL(request.url);
    requests.push({
      method: request.method,
      url: origin + pathname,
      usesTestToken: request.headers.get("authorization") === "Bearer invented-access-token",
    });
  });
  try {
    server.listen({ onUnhandledRequest: "error" });
    await writeFile(
      join(dir, "credentials.json"),
      JSON.stringify({
        client_id: "invented-client",
        client_secret: "invented-secret",
      }),
    );
    await writeFile(
      join(dir, "tokens.json"),
      JSON.stringify({ access_token: "invented-access-token" }),
    );
    const localServices = join(dir, "local-services.mjs");
    await writeFile(
      localServices,
      "export const getAccounts = () => []; export const createLogger = () => ({info(){},warn(){},error(){}}); export const shell = {};",
    );
    await symlink(join(process.cwd(), "node_modules"), join(dir, "node_modules"), "junction");
    await build({
      configFile: false,
      envDir: false,
      logLevel: "silent",
      define: { "process.env.EXO_USER_DATA_DIR": JSON.stringify(dir) },
      resolve: {
        alias: {
          "../db": localServices,
          "./logger": localServices,
          electron: localServices,
        },
      },
      build: {
        ssr: true,
        outDir: join(dir, "clients"),
        rollupOptions: {
          input: {
            gmail: "src/main/services/gmail-client.ts",
            calendar: "src/extensions/mail-ext-calendar/src/google-calendar-client.ts",
          },
          output: { format: "cjs", entryFileNames: "[name].cjs" },
        },
      },
    });
    const require = createRequire(import.meta.url);
    const { GmailClient }: typeof import("../../src/main/services/gmail-client") = require(
      join(dir, "clients/gmail.cjs"),
    );
    const {
      getCalendarList,
    }: typeof import("../../src/extensions/mail-ext-calendar/src/google-calendar-client") = require(
      join(dir, "clients/calendar.cjs"),
    );
    const client = new GmailClient();
    await client.connect();
    expect(await client.fetchDisplayName()).toBe("Invented Profile");
    expect(await getCalendarList("default")).toMatchObject([{ id: "invented-calendar" }]);
    expect(requests).toHaveLength(4);
    for (const url of [sendAs, profile, userinfo, calendars]) {
      expect(requests).toContainEqual({
        method: "GET",
        url,
        usesTestToken: true,
      });
    }
  } finally {
    server.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    await rm(dir, { recursive: true, force: true });
  }
});
