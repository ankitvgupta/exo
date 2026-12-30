import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants, watch } from "node:fs";
import {
  link,
  lstat,
  open,
  readFile,
  readdir,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const digest = /^[0-9a-f]{64}$/;
const revision = /^[0-9a-f]{40}$/;
const sdkCommand =
  "node scripts/agentic-verify.mjs --mode=verify-diff --budget-usd=1.5 --timeout-ms=1200000 --action-budget=70 --data=demo --cdp-port=9223 --attach-cdp --diff-stdin";
const probe = "/fixture/inbox-startup-probe.mjs";
const recordDirectory = "exo-test-observations";

async function read(command, args, options) {
  try {
    return (
      await exec(command, args, {
        timeout: 15000,
        maxBuffer: 65536,
        ...options,
      })
    ).stdout.trim();
  } catch {
    throw Error("Startup provenance check failed");
  }
}

async function absent(file) {
  try {
    await lstat(file);
    return false;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return true;
  }
}

const inspect = (id, format) => read("docker", ["inspect", "--format", format, id]);

function hostPath(source) {
  return process.platform === "darwin" ? source.replace(/^\/host_mnt(?=\/|$)/, "") || "/" : source;
}

const inside = (dir, file) => file === dir || file.startsWith(dir.replace(/\/$/, "") + "/");

async function checkFixture(arm, sourceDir) {
  const id = arm.containerId;
  assert(digest.test(id) && revision.test(arm.revision) && digest.test(arm.packageSha256));
  assert.equal(
    await inspect(
      id,
      "{{.Id}} {{.State.Running}} {{.HostConfig.NetworkMode}} {{.HostConfig.Privileged}} {{.RestartCount}}",
    ),
    `${id} true none false 0`,
  );
  assert(/^\/[a-zA-Z0-9/_-]+$/.test(arm.product));
  const mounts = JSON.parse(await inspect(id, "{{json .Mounts}}"));
  const packageMount = mounts
    .filter((m) => inside(m.Destination, arm.product))
    .sort((a, b) => b.Destination.length - a.Destination.length)[0];
  assert(packageMount && !packageMount.RW, "Product must be mounted read-only");
  const dest = join(arm.product, "resources", recordDirectory);
  const interior = mounts.filter(
    (m) => m.Destination !== arm.product && inside(arm.product, m.Destination),
  );
  assert.equal(interior.length, sourceDir ? 1 : 0);
  if (sourceDir) {
    const [m] = interior;
    assert(
      m.Type === "bind" && !m.RW && m.Destination === dest && hostPath(m.Source) === sourceDir,
      "Expected only the fresh read-only observation directory",
    );
    assert(
      !mounts.some(
        (m) => m !== interior[0] && m.Type === "bind" && inside(hostPath(m.Source), sourceDir),
      ),
      "Unexpected host directory exposure",
    );
  }
  const sum = await read("docker", ["exec", id, "sha256sum", probe]);
  assert.equal(sum, `${arm.probeSha256}  ${probe}`, "Probe differs from attestation");
}

async function measure(arm, role, run, profile, signal) {
  signal.throwIfAborted();
  const child = spawn("docker", ["exec", "-i", arm.containerId, "node", probe], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = once(child, "exit");
  exited.catch(() => {});
  const stop = () => child.stdin.end();
  const close = async () => {
    stop();
    const timer = setTimeout(() => child.kill(), 15000);
    try {
      const [code] = await exited;
      assert.equal(code, 0, "Probe did not shut down cleanly");
    } finally {
      clearTimeout(timer);
    }
  };
  child.stdin.on("error", () => {});
  signal.addEventListener("abort", stop, { once: true });
  const lines = createInterface({ input: child.stdout });
  try {
    const response = once(lines, "line", { signal });
    child.stdin.write(
      JSON.stringify({
        role,
        run,
        revision: arm.revision,
        product: arm.product,
        packageSha256: arm.packageSha256,
        profile: profile.directory,
        profileSha256: profile.sha256,
      }) + "\n",
    );
    const [line] = await Promise.race([
      response,
      exited.then(() => {
        throw Error("Fixture ended before first hit");
      }),
    ]);
    assert(line.length < 2048);
    const s = JSON.parse(line);
    assert(
      s.run === run &&
        s.role === role &&
        s.revision === arm.revision &&
        s.packageSha256 === arm.packageSha256 &&
        s.profileSha256 === profile.sha256,
    );
    assert(
      Number.isFinite(s.startMs) &&
        s.startMs >= 0 &&
        Number.isFinite(s.firstHitMs) &&
        s.firstHitMs >= s.startMs,
    );
    assert(
      Number.isSafeInteger(Math.round(s.documentOriginMs * 1000)) &&
        s.documentOriginMs > 0 &&
        /^[a-f0-9]{32}$/i.test(s.target),
    );
    assert(Number.isSafeInteger(s.pid) && s.pid > 1);
    const sample = {
      revision: s.revision,
      packageSha256: s.packageSha256,
      pid: s.pid,
      startMs: s.startMs,
      firstHitMs: s.firstHitMs,
      durationMs: s.firstHitMs - s.startMs,
      documentOriginMs: s.documentOriginMs,
      target: s.target,
    };
    return { sample, exited, close };
  } catch (e) {
    await close().catch(() => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
    lines.close();
  }
}

async function observeStartupPair({ base, head, profile, publicDirectory, signal }) {
  assert(
    base.revision !== head.revision &&
      base.containerId !== head.containerId &&
      digest.test(profile.sha256),
  );
  assert.equal(await realpath(publicDirectory), publicDirectory);
  assert.equal((await readdir(publicDirectory)).length, 0);
  const probeHash = createHash("sha256")
    .update(await readFile(new URL("./inbox-startup-probe.mjs", import.meta.url)))
    .digest("hex");
  assert(head.probeSha256 === probeHash && base.probeSha256 === probeHash);
  const { attestReturningProfile } = await import("./inbox-startup-probe.mjs");
  assert.equal(
    await attestReturningProfile(
      profile.coldFile,
      profile.approvedColdSha256,
      profile.hostDirectory,
    ),
    profile.sha256,
    "Profile attestation mismatch",
  );
  const run = randomUUID(),
    root = dirname(publicDirectory);
  const privateRoot = await lstat(root);
  assert(
    privateRoot.isDirectory() &&
      privateRoot.uid === process.getuid() &&
      (privateRoot.mode & 0o077) === 0,
    "Expected a private operator run directory",
  );
  await writeFile(join(root, "startup.claim"), run, {
    flag: "wx",
    mode: 0o600,
  });
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const deadline = AbortSignal.any([active, AbortSignal.timeout(5 * 60000)]);
  let candidate, published;
  const close = async () => {
    stop.abort();
    if (published)
      await unlink(published).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    await candidate?.close();
  };
  try {
    await Promise.all([checkFixture(base), checkFixture(head, publicDirectory)]);
    const reference = await measure(base, "base", run, profile, deadline);
    await reference.close();
    candidate = await measure(head, "head", run, profile, deadline);
    candidate.exited.then(
      () => stop.abort(),
      () => stop.abort(),
    );
    active.addEventListener(
      "abort",
      () => {
        void close().catch(() => {});
      },
      { once: true },
    );
    active.throwIfAborted();
    const sample = {
      version: 1,
      run,
      profileSha256: profile.sha256,
      base: reference.sample,
      head: candidate.sample,
    };
    return {
      signal: active,
      sample,
      close,
      async publish(binding) {
        assert(binding === null || digest.test(binding));
        const pending = join(root, `${run}.tmp`);
        active.throwIfAborted();
        assert(!published && (await readdir(publicDirectory)).length === 0);
        await writeFile(pending, JSON.stringify({ ...sample, binding }) + "\n", {
          flag: "wx",
          mode: 0o444,
        });
        try {
          const final = join(
            publicDirectory,
            `startup-${Math.round(sample.head.documentOriginMs * 1000)}.json`,
          );
          active.throwIfAborted();
          await link(pending, final);
          published = final;
          active.throwIfAborted();
        } catch (e) {
          await close();
          throw e;
        } finally {
          await unlink(pending);
        }
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}

const rehearsalLabel = '{{index .Config.Labels "org.exo.startup.offline"}}';

export async function rehearseStartupObservation(options, readCurrent) {
  for (const arm of [options.base, options.head])
    assert.equal(await inspect(arm.containerId, rehearsalLabel), "true");
  const pair = await observeStartupPair(options);
  try {
    await readCurrent(null);
    await pair.publish(null);
    await readCurrent(pair.sample);
  } finally {
    await pair.close();
  }
}

async function enrollment(file, id, sha, signal, stop) {
  while (await absent(file)) await delay(50, undefined, { signal });
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    assert(stat.isFile() && stat.size > 0 && stat.size <= 1024);
    const e = JSON.parse(await fd.readFile("utf8"));
    assert.deepEqual(Object.keys(e).sort(), ["container_id", "exec_id", "pid", "sha", "starttime"]);
    assert(e.container_id === id && e.sha === sha && digest.test(e.exec_id));
    assert(
      Number.isSafeInteger(e.pid) &&
        e.pid > 1 &&
        Number.isSafeInteger(e.starttime) &&
        e.starttime > 0,
    );
    const watcher = watch(dirname(file), (_event, name) => {
      if (!name || name === "node.json") stop.abort();
    });
    watcher.on("error", () => stop.abort());
    stop.signal.addEventListener("abort", () => watcher.close(), { once: true });
    const current = await lstat(file);
    assert(
      current.isFile() &&
        stat.dev === current.dev &&
        stat.ino === current.ino &&
        stat.size === current.size &&
        stat.mtimeMs === current.mtimeMs,
      "Enrollment changed",
    );
    signal.throwIfAborted();
    return e.exec_id;
  } finally {
    await fd.close();
  }
}

export function dispatchLifetime(command, stop) {
  let armed = false,
    created,
    started,
    born = false,
    running = false,
    checkpoint,
    checked = false;
  function accept(action, execId) {
    if (action === "create") {
      if (born) return stop.abort();
      born = true;
    } else if (action === "start") {
      if (!born || running) return stop.abort();
      running = true;
    } else if (action === checkpoint) {
      if (!running || checked) return stop.abort();
      checked = true;
    } else if (action === `exec_create: ${command}`) {
      if (!armed || created || !digest.test(execId)) return stop.abort();
      created = execId;
    } else if (action === `exec_start: ${command}`) {
      if (!created || started || created !== execId) return stop.abort();
      started = execId;
    } else if (
      (action === "exec_die" && execId === created) ||
      ["die", "stop", "kill", "restart", "destroy", "pause"].includes(action)
    )
      stop.abort();
  }
  return {
    accept,
    checkpoint(command) {
      checkpoint = `exec_start: ${command}`;
    },
    async arm(signal) {
      while (!checked) await delay(20, undefined, { signal });
      signal.throwIfAborted();
      assert(!armed);
      armed = true;
    },
    async confirm(execId, signal) {
      while (!started) await delay(20, undefined, { signal });
      signal.throwIfAborted();
      assert.equal(started, execId);
    },
  };
}

function dispatchEvents(id, since, stop) {
  const events = spawn(
    "docker",
    [
      "events",
      "--since",
      since,
      "--filter",
      `container=${id}`,
      "--filter",
      "type=container",
      "--format",
      '{{json .Action}} {{index .Actor.Attributes "execID"}}',
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const lines = createInterface({ input: events.stdout }),
    state = dispatchLifetime(sdkCommand, stop);
  events.once("error", () => stop.abort());
  events.once("exit", () => stop.abort());
  lines.on("line", (line) => {
    const value = /^("(?:[^"\\]|\\.)*") (.*)$/.exec(line);
    if (!value) return stop.abort();
    state.accept(JSON.parse(value[1]), value[2]);
  });
  stop.signal.addEventListener(
    "abort",
    () => {
      events.kill();
      lines.close();
    },
    { once: true },
  );
  return state;
}

export async function runWithStartupObservation(options) {
  const { base, head, controlCwd, sdkContainerId: id, enrollmentFile } = options;
  assert(digest.test(id));
  for (const arm of [base, head])
    assert.notEqual(await inspect(arm.containerId, rehearsalLabel), "true");
  assert.equal(
    await inspect(
      `exo-prepr-${head.revision}-agentic`,
      "{{.Id}} {{.State.Running}} {{.RestartCount}} {{.HostConfig.NetworkMode}}",
    ),
    `${id} true 0 none`,
  );
  const since = String(Math.floor(Date.parse(await inspect(id, "{{.Created}}")) / 1000) - 1);
  const git = (...args) => read("git", ["--no-replace-objects", ...args], { cwd: controlCwd });
  assert.equal(await git("rev-parse", "HEAD"), head.revision);
  assert.equal(await git("rev-parse", "origin/main"), base.revision);
  assert.equal(await git("status", "--porcelain"), "");
  assert.equal(await realpath(dirname(enrollmentFile)), dirname(enrollmentFile));
  assert.equal(enrollmentFile, join(dirname(enrollmentFile), "node.json"));
  assert(!enrollmentFile.startsWith(options.publicDirectory + "/"));
  for (const container of [base.containerId, head.containerId, id]) {
    const binds = JSON.parse(await inspect(container, "{{json .Mounts}}")).filter(
      (m) => m.Type === "bind",
    );
    assert(
      !binds.some((m) => inside(hostPath(m.Source), enrollmentFile)),
      "Private enrollment visible to a worker",
    );
  }
  assert(
    options.controllerEnv?.HOME && options.controllerEnv?.PATH,
    "Explicit isolated controller environment required",
  );
  const localProbe = await readFile(join(controlCwd, "scripts/lib/inbox-startup-probe.mjs"));
  assert.equal(createHash("sha256").update(localProbe).digest("hex"), head.probeSha256);
  assert(await absent(enrollmentFile));
  const stop = new AbortController(),
    events = dispatchEvents(id, since, stop);
  const signal = AbortSignal.any([options.signal, stop.signal]);
  let pair,
    finished,
    published = false;
  try {
    pair = await observeStartupPair({ ...options, signal });
    const active = pair.signal;
    const target = pair.sample.head.target;
    const checkTarget = `(async()=>{const pages=(await(await fetch('http://127.0.0.1:9223/json/list',{signal:AbortSignal.timeout(2000)})).json()).filter(p=>p.type==='page');process.exitCode=Number(pages.length!==1||pages[0].id!==process.argv[1]);})().catch(()=>process.exitCode=1)`;
    const checkArgs = ["node", "-e", checkTarget, target, pair.sample.run];
    events.checkpoint(checkArgs.join(" "));
    await read("docker", ["exec", id, ...checkArgs]);
    active.throwIfAborted();
    assert(await absent(enrollmentFile), "Enrollment preceded controller dispatch");
    await events.arm(AbortSignal.any([active, AbortSignal.timeout(5000)]));
    const controller = spawn("npm", ["run", "pre-pr", "--", "--isolated-full"], {
      cwd: controlCwd,
      env: options.controllerEnv,
      stdio: "ignore",
    });
    finished = once(controller, "exit");
    finished.then(
      () => stop.abort(),
      () => stop.abort(),
    );
    const execId = await enrollment(enrollmentFile, id, head.revision, active, stop);
    await events.confirm(execId, active);
    const binding = createHash("sha256")
      .update([pair.sample.run, id, execId].join(":"))
      .digest("hex");
    await pair.publish(binding);
    published = true;
    await finished;
  } catch (e) {
    if (!finished) throw e;
  } finally {
    stop.abort();
    try {
      await pair?.close();
    } finally {
      if (finished) await finished;
    }
  }
  const [code] = await finished;
  return { controllerExit: code, published };
}
