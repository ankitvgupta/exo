import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attestReturningProfile } from "../../scripts/lib/inbox-startup-probe.mjs";
import { dispatchLifetime } from "../../scripts/lib/inbox-startup-record.mjs";

test("the returning fixture adds just the reviewed cached analysis to the approved DB", async () => {
  const root = await mkdtemp(join(tmpdir(), "inbox-profile-test-"));
  try {
    const cold = join(root, "cold.db");
    const dir = join(root, "returning");
    await mkdir(join(dir, "data"), { recursive: true });
    const db = new DatabaseSync(cold);
    db.exec(`
      CREATE TABLE emails(id,thread_id,account_id,from_address,body,subject);
      INSERT INTO emails VALUES('synthetic-runtime-message','synthetic-runtime-thread','default','studio@example.invalid','Synthetic runtime receipt for Indigo Paper Lab.','Fictional receipt');
      CREATE TABLE accounts(id); INSERT INTO accounts VALUES('default');
      CREATE TABLE analyses(email_id,needs_reply,reason,analyzed_at);
      CREATE TABLE correspondent_profiles(email,dominant_greeting,dominant_signoff,formality_score);
      INSERT INTO correspondent_profiles VALUES('amber-sample@example.invalid','sample','sample',0.5),('blue-sample@example.invalid','sample','sample',0.5);
      CREATE TABLE extension_storage(extension_id,key,value);
      INSERT INTO extension_storage VALUES('calendar','setting:enabled','true'),('web-search','setting:enabled','true');
    `);
    db.close();
    const pinned = createHash("sha256")
      .update(await readFile(cold))
      .digest("hex");
    const file = join(dir, "data", "exo-demo.db");
    await copyFile(cold, file);
    const attest = () => attestReturningProfile(cold, pinned, dir);
    await expect(attest()).rejects.toThrow();
    const returning = new DatabaseSync(file);
    try {
      returning.exec(
        `INSERT INTO analyses VALUES('synthetic-runtime-message',1,'Acknowledge this fictional receipt.',1)`,
      );
      expect(await attest()).toMatch(/^[\da-f]{64}$/);
      returning.exec(`UPDATE emails SET subject='Different fictional receipt'`);
      await expect(attest()).rejects.toThrow("Unexpected returning-profile delta");
    } finally {
      returning.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only one live exec can bind a provision", async () => {
  const first = "1".repeat(64);
  const second = "2".repeat(64);
  const session = () => {
    const stop = new AbortController();
    return { state: dispatchLifetime("fixture", stop), signal: stop.signal };
  };
  const early = session();
  early.state.accept("exec_create: fixture", first);
  expect(early.signal.aborted).toBe(true);

  for (const [action, id] of [
    ["exec_create: fixture", second],
    ["exec_start: fixture", second],
    ["exec_die", first],
    ["restart", ""],
  ]) {
    const { state, signal } = session();
    state.accept("create", "");
    state.accept("start", "");
    state.checkpoint("test-read");
    state.accept("exec_start: test-read", second);
    await state.arm(signal);
    state.accept("exec_create: fixture", first);
    state.accept("exec_start: fixture", first);
    await state.confirm(first, signal);
    await expect(state.confirm(second, signal)).rejects.toThrow();
    state.accept("exec_die", second);
    expect(signal.aborted).toBe(false);
    state.accept(action, id);
    expect(signal.aborted).toBe(true);
  }
});
