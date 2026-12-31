import { expect, test } from "@playwright/test";
import { Agent } from "node:http";
import { Duplex } from "node:stream";
import { mock } from "node:test";
import { requestOllama } from "../../src/main/services/ollama-loopback";
import {
  LocalDecisionUnavailable,
  LocalOllamaRuntime,
} from "../../src/main/services/local-ollama-runtime";

test("local request diagnostics contain only transport metadata, never the payload or response", async () => {
  const body = JSON.stringify({ statusCode: 500, path: "/untrusted", answers: {} });
  const socket = new Duplex({
    read() {
      this.push(
        `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
      );
      this.push(null);
    },
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const connection = mock.method(Agent.prototype, "createConnection", () => socket);
  const observed: unknown[] = [];
  try {
    await requestOllama(
      "/v1/systemone",
      AbortSignal.timeout(2000),
      { state: "private" },
      (request) => observed.push(request),
    );
    expect(observed).toEqual([
      {
        hostname: "127.0.0.1",
        port: 11434,
        path: "/v1/systemone",
        method: "POST",
        statusCode: 200,
        durationMs: expect.any(Number),
      },
    ]);
  } finally {
    connection.mock.restore();
  }
});

function gate() {
  let open!: () => void;
  const waiting = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, waiting };
}

const version = "1.2.3";
const executable = "/fake/ollama";

function harness() {
  const children: { path: string; stops: number; exit: () => void }[] = [];
  const deps = {
    probe: async (): Promise<string | null> => null,
    find: async (): Promise<string | undefined> => executable,
    start: (path: string) => {
      const { waiting: exited, open: exit } = gate();
      const child = { path, stops: 0, exit };
      children.push(child);
      return {
        exited,
        stop: () => {
          child.stops++;
          exit();
        },
      };
    },
    timeoutMs: 3000,
    pollMs: 1,
  };
  return { deps, runtime: new LocalOllamaRuntime(deps), children };
}

test("uses an already running external server without finding, starting or stopping a CLI", async () => {
  const { deps, runtime, children } = harness();
  deps.probe = async () => version;
  deps.find = async () => {
    throw new Error("Unexpected CLI discovery");
  };
  expect(await runtime.ensureReady()).toBe(version);
  runtime.stop();
  expect(await runtime.ensureReady()).toBe(version);
  runtime.shutdown();
  expect(children).toHaveLength(0);
  await expect(runtime.ensureReady()).rejects.toThrow(/shutting down/i);
});

test("concurrent callers share one startup; mode change and shutdown stop only their own child", async () => {
  const { deps, runtime, children } = harness();
  deps.probe = async () => (children.some((child) => child.stops === 0) ? version : null);
  const callers = [runtime.ensureReady(), runtime.ensureReady(), runtime.ensureReady()];
  expect(await Promise.all(callers)).toEqual([version, version, version]);
  expect(children.map((c) => c.path)).toEqual([executable]);
  runtime.stop();
  expect(children.map((c) => c.stops)).toEqual([1]);
  expect(await runtime.ensureReady()).toBe(version);
  runtime.shutdown();
  runtime.shutdown();
  expect(children.map((c) => c.stops)).toEqual([1, 1]);
  await expect(runtime.ensureReady()).rejects.toThrow(/shutting down/i);
});

test("a missing CLI leaves the port untouched and a later external server can be used", async () => {
  const { deps, runtime, children } = harness();
  deps.find = async () => undefined;
  await expect(runtime.ensureReady()).rejects.toThrow(/CLI not found/i);
  deps.probe = async () => version;
  expect(await runtime.ensureReady()).toBe(version);
  expect(children).toHaveLength(0);
});

test("a busy non-Ollama port does not start a replacement", async () => {
  const { deps, runtime, children } = harness();
  deps.probe = async () => {
    throw new LocalDecisionUnavailable("Port is occupied");
  };
  await expect(runtime.ensureReady()).rejects.toThrow("Port is occupied");
  expect(children).toHaveLength(0);
});

test("a protocol upgrade rejects the probe and closes the socket", async () => {
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, done) {
      this.push(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
      done();
    },
  });
  const connection = mock.method(Agent.prototype, "createConnection", () => socket);
  try {
    await expect(requestOllama("/api/version", AbortSignal.timeout(2000))).rejects.toThrow(
      /upgrade/i,
    );
    expect(socket.destroyed).toBe(true);
  } finally {
    connection.mock.restore();
  }
});

test("changing models invalidates active requests but reuses the owned daemon", async () => {
  const { deps, runtime, children } = harness();
  deps.probe = async () => (children.length ? version : null);
  await runtime.ensureReady();
  const previous = runtime.signal;
  runtime.invalidate();
  expect(previous.aborted).toBe(true);
  expect(runtime.signal.aborted).toBe(false);
  expect(await runtime.ensureReady()).toBe(version);
  expect(children.map((child) => child.stops)).toEqual([0]);
  runtime.shutdown();
  expect(children[0].stops).toBe(1);
});

test("a failed later probe stops the owned daemon so a retry can relaunch", async () => {
  const { deps, runtime, children } = harness();
  const running = async () => (children.some((child) => !child.stops) ? version : null);
  deps.probe = running;
  await runtime.ensureReady();
  deps.probe = async () => {
    throw new LocalDecisionUnavailable("Probe timed out");
  };
  await expect(runtime.ensureReady()).rejects.toThrow("Probe timed out");
  expect(children[0].stops).toBe(1);
  deps.probe = running;
  expect(await runtime.ensureReady()).toBe(version);
  expect(children).toHaveLength(2);
  runtime.shutdown();
});

for (const failure of ["timeout", "probe error", "early exit"]) {
  test(`cleans up after ${failure} during startup and permits a fresh attempt`, async () => {
    const { deps, runtime, children } = harness();
    if (failure === "timeout") deps.timeoutMs = 100;
    deps.probe = async () => {
      if (!children.length) return null;
      if (failure === "probe error") throw new Error("bad response");
      if (failure === "early exit") children[0].exit();
      return null;
    };
    await expect(runtime.ensureReady()).rejects.toThrow(LocalDecisionUnavailable);
    expect(children.map((c) => c.stops)).toEqual([failure === "early exit" ? 0 : 1]);
    deps.probe = async () => (children.length === 2 ? version : null);
    deps.timeoutMs = 3000;
    expect(await runtime.ensureReady()).toBe(version);
    expect(children).toHaveLength(2);
    runtime.shutdown();
    expect(children[1].stops).toBe(1);
  });
}

test("cancelled discovery cannot launch a late child or clear a newer startup", async () => {
  const { deps, runtime, children } = harness();
  const entered = gate();
  const release = gate();
  deps.find = async () => {
    entered.open();
    await release.waiting;
    return executable;
  };
  const stale = runtime.ensureReady();
  await entered.waiting;
  runtime.stop();
  deps.find = async () => executable;
  deps.probe = async () => (children.length ? version : null);
  expect(await runtime.ensureReady()).toBe(version);
  release.open();
  await expect(stale).rejects.toThrow(/cancelled/i);
  expect(children.map((c) => c.stops)).toEqual([0]);
  runtime.shutdown();
  expect(children[0].stops).toBe(1);
});
