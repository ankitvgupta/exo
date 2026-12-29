import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const id = "synthetic-runtime-message";
const thread = "synthetic-runtime-thread";
export const followUp = "Acknowledge this fictional receipt.";

async function files(root, prefix = "") {
  const result = [];
  for (const entry of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...(await files(root, name)));
    else {
      assert(entry.isFile(), "Unexpected non-regular fixture entry");
      result.push(name);
    }
  }
  return result.sort();
}

export async function treeDigest(root, names) {
  const tree = createHash("sha256");
  for (const name of names ?? (await files(root))) {
    const file = createHash("sha256");
    for await (const chunk of createReadStream(join(root, name))) file.update(chunk);
    tree.update(`${file.digest("hex")}  ${name}\n`);
  }
  return tree.digest("hex");
}

export function assertReturningInbox(db) {
  const count = (sql, ...args) => db.prepare(`SELECT count(*) AS n FROM ${sql}`).get(...args).n;
  assert.equal(count("emails"), 1);
  assert.equal(
    count(
      "emails WHERE id=? AND thread_id=? AND account_id='default' AND from_address=? AND body=?",
      id,
      thread,
      "studio@example.invalid",
      "Synthetic runtime receipt for Indigo Paper Lab.",
    ),
    1,
  );
  assert.equal(count("analyses"), 1);
  assert.equal(
    count(
      "analyses WHERE email_id=? AND needs_reply=1 AND reason=? AND typeof(analyzed_at)='integer' AND analyzed_at>0",
      id,
      followUp,
    ),
    1,
  );
  assert.equal(count("accounts"), 1);
  assert.equal(count("accounts WHERE id='default'"), 1);
  assert.equal(count("correspondent_profiles"), 2);
  assert.equal(
    count(
      "correspondent_profiles WHERE email IN (?,?) AND dominant_greeting='sample' AND dominant_signoff='sample' AND formality_score=0.5",
      "amber-sample@example.invalid",
      "blue-sample@example.invalid",
    ),
    2,
  );
  assert.equal(count("extension_storage"), 2);
  assert.equal(
    count(
      "extension_storage WHERE extension_id IN ('calendar','web-search') AND key='setting:enabled' AND value='true'",
    ),
    2,
  );
  const allowed = new Set([
    "accounts",
    "emails",
    "analyses",
    "correspondent_profiles",
    "extension_storage",
    "schema_version",
    "sqlite_sequence",
    "emails_fts",
    "emails_fts_data",
    "emails_fts_idx",
    "emails_fts_docsize",
    "emails_fts_config",
    "emails_fts_content",
  ]);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    assert(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name));
    if (!allowed.has(name)) assert.equal(count(`"${name}"`), 0, "Unexpected populated table");
  }
}

export async function attestReturningProfile(coldFile, coldSha256, directory) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(coldFile)) hash.update(chunk);
  assert.equal(hash.digest("hex"), coldSha256, "Unapproved cold fixture");
  const names = await files(directory);
  assert.deepEqual(names, ["data/exo-demo.db"]);
  const db = new DatabaseSync(join(directory, names[0]), { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS cold").run(coldFile);
    db.exec("PRAGMA query_only=ON");
    const same = (query) => {
      for (const [a, b] of [
        ["main", "cold"],
        ["cold", "main"],
      ]) {
        const difference = db.prepare(`SELECT EXISTS(${query(a)} EXCEPT ${query(b)}) AS n`).get();
        assert.equal(difference.n, 0, "Unexpected returning-profile delta");
      }
    };
    same((s) => `SELECT type,name,tbl_name,sql FROM ${s}.sqlite_schema`);
    assert.equal(db.prepare("SELECT count(*) n FROM cold.analyses").get().n, 0);
    assertReturningInbox(db);
    assert.deepEqual(
      db
        .prepare("PRAGMA main.table_info(analyses)")
        .all()
        .map((c) => c.name),
      ["email_id", "needs_reply", "reason", "analyzed_at"],
    );
    for (const { name } of db
      .prepare("SELECT name FROM cold.sqlite_schema WHERE type='table' AND name!='analyses'")
      .all()) {
      assert(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name));
      const cols = db
        .prepare(`PRAGMA cold.table_info("${name}")`)
        .all()
        .map((_, i) => i + 1)
        .join(",");
      same((s) => `SELECT *,count(*) FROM ${s}."${name}" GROUP BY ${cols}`);
    }
    return await treeDigest(directory, names);
  } finally {
    db.close();
  }
}

async function copyProfile(source, destination, digest) {
  const names = await files(source);
  assert.deepEqual(names, ["data/exo-demo.db"]);
  await mkdir(join(destination, "data"), { recursive: true });
  for (const name of names) await copyFile(join(source, name), join(destination, name));
  assert.equal(await treeDigest(destination, names), digest, "Profile differs from attestation");
  const db = new DatabaseSync(join(destination, "data/exo-demo.db"), {
    readOnly: true,
  });
  try {
    assertReturningInbox(db);
  } finally {
    db.close();
  }
}

const readyExpression = `(() => {
  const buttons = document.querySelectorAll('[data-thread-id="${thread}"] > button');
  const b = buttons[0];
  if (buttons.length !== 1 || !b || b.disabled) return null;
  const r = b.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    ? performance.timeOrigin : null;
})()`;

async function observe(url, targetUrl, stop) {
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]);
  let target;
  while (!target) {
    signal.throwIfAborted();
    try {
      const list = await (
        await fetch(`${url}/json/list`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(500)]),
        })
      ).json();
      target = list.find((page) => page.type === "page" && page.url === targetUrl);
    } catch {
      signal.throwIfAborted();
    }
    if (!target) await delay(10, undefined, { signal });
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let sampled = false,
    seq = 0;
  const replies = new Map();
  const disconnected = () => stop.abort();
  ws.addEventListener("close", disconnected, { once: true });
  ws.addEventListener("error", disconnected, { once: true });
  ws.addEventListener("message", ({ data }) => {
    const msg = JSON.parse(data);
    if (
      sampled &&
      ((msg.method === "Page.frameNavigated" && !msg.params.frame.parentId) ||
        msg.method === "Inspector.detached")
    )
      stop.abort();
    replies.get(msg.id)?.(msg);
    replies.delete(msg.id);
  });
  const send = (method, params = {}) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const abort = () => reject(Error("Fixture observation ended"));
      signal.addEventListener("abort", abort, { once: true });
      replies.set(id, (msg) => {
        signal.removeEventListener("abort", abort);
        if (msg.error || msg.result.exceptionDetails) reject(Error("Fixture observation failed"));
        else resolve(msg.result);
      });
      signal.throwIfAborted();
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  try {
    await once(ws, "open", { signal });
    await send("Page.enable");
    for (;;) {
      const { result } = await send("Runtime.evaluate", {
        expression: readyExpression,
        returnByValue: true,
      });
      const origin = result.value;
      if (Number.isFinite(origin) && origin > 0) {
        sampled = true;
        stop.signal.addEventListener("abort", () => ws.close(), { once: true });
        return {
          target: target.id,
          documentOriginMs: origin,
          firstHitMs: performance.now(),
        };
      }
      await delay(8, undefined, { signal });
    }
  } finally {
    if (!sampled) ws.close();
  }
}

async function run(spec, stop) {
  assert(process.platform === "linux" && process.env.DISPLAY);
  assert(
    Object.values(networkInterfaces())
      .flat()
      .every((i) => i.internal),
    "Private network namespace required",
  );
  assert(["base", "head"].includes(spec.role) && /^[a-f0-9]{40}$/.test(spec.revision));
  assert(/^[a-f0-9]{64}$/.test(spec.packageSha256) && /^[a-f0-9]{64}$/.test(spec.profileSha256));
  assert.equal(
    await treeDigest(spec.product),
    spec.packageSha256,
    "Package differs from attestation",
  );
  const dir = await mkdtemp(join(tmpdir(), "exo-inbox-launch-"));
  let app;
  try {
    await copyProfile(spec.profile, dir, spec.profileSha256);
    await mkdir(join(dir, "home"));
    const socket = createServer();
    const bound = once(socket, "listening", { signal: stop.signal });
    socket.listen(9223, "127.0.0.1");
    await bound;
    await new Promise((done) => socket.close(done));
    stop.signal.throwIfAborted();
    const env = {
      HOME: join(dir, "home"),
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
      DISPLAY: process.env.DISPLAY,
      EXO_HEADLESS: "true",
      EXO_DEMO_MODE: "true",
      EXO_USER_DATA_DIR: dir,
    };
    if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY;
    const args = ["--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=9223"];
    if (process.getuid() === 0) args.push("--no-sandbox");
    const executable = join(spec.product, "exo");
    const startMs = performance.now();
    app = spawn(executable, args, { env, detached: true, stdio: "ignore" });
    app.once("error", () => stop.abort());
    app.once("exit", () => stop.abort());
    const targetUrl = pathToFileURL(
      join(spec.product, "resources/app.asar/out/renderer/index.html"),
    ).href;
    const sample = await observe("http://127.0.0.1:9223", targetUrl, stop);
    const stopped = once(stop.signal, "abort");
    stop.signal.throwIfAborted();
    process.stdout.write(
      JSON.stringify({
        run: spec.run,
        role: spec.role,
        revision: spec.revision,
        packageSha256: spec.packageSha256,
        profileSha256: spec.profileSha256,
        pid: app.pid,
        startMs,
        ...sample,
      }) + "\n",
    );
    await stopped;
  } finally {
    if (app?.pid) {
      try {
        process.kill(-app.pid, "SIGKILL");
      } catch (err) {
        if (err.code !== "ESRCH") throw err;
      }
      if (app.exitCode === null && app.signalCode === null) await once(app, "exit");
    }
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController();
  const input = createInterface({ input: process.stdin });
  input.once("close", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  try {
    const [line] = await once(input, "line");
    await run(JSON.parse(line), stop);
  } catch {
    process.stderr.write("Isolated startup observation unavailable\n");
    process.exitCode = 1;
  } finally {
    input.close();
  }
}
