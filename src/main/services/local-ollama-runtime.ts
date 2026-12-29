import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { valid } from "semver";
import { z } from "zod";
import { getDataDir } from "../data-dir";
import { findInstalledOllama } from "./installed-ollama-cli";
import { requestOllama } from "./ollama-loopback";

export class LocalDecisionUnavailable extends Error {}
export class InvalidLocalDecision extends LocalDecisionUnavailable {
  constructor() {
    super("Ollama returned an invalid decision. No analysis was saved.");
  }
}

const collision = "Port 11434 is not responding as Ollama. Check the local service and retry.";
const version = z.object({ version: z.string().refine((v) => valid(v) !== null) });

async function probe(signal: AbortSignal): Promise<string | null> {
  try {
    return version.parse(await requestOllama("/api/version", signal)).version;
  } catch (error) {
    if (signal.aborted) {
      throw new LocalDecisionUnavailable(
        "Timed out checking Ollama on port 11434. Check the local service and retry.",
      );
    }
    if (error instanceof Error && "code" in error && error.code === "ECONNREFUSED") return null;
    throw new LocalDecisionUnavailable(collision);
  }
}

function start(executable: string) {
  const home = join(getDataDir(), "ollama-service");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const models = process.env.OLLAMA_MODELS;
  const child = spawn(executable, ["serve"], {
    shell: false,
    stdio: "ignore",
    env: {
      HOME: home,
      TMPDIR: process.env.TMPDIR,
      PATH: `${dirname(executable)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      OLLAMA_HOST: "127.0.0.1:11434",
      OLLAMA_MODELS: models && isAbsolute(models) ? models : join(homedir(), ".ollama", "models"),
      OLLAMA_NO_CLOUD: "1",
      OLLAMA_NOPRUNE: "1",
      OLLAMA_NUM_PARALLEL: "1",
    },
  });
  const exited = new Promise<void>((resolve) => {
    child.once("error", () => resolve());
    child.once("exit", () => resolve());
  });
  return {
    exited,
    stop: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    },
  };
}

function untilCancelled<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export class LocalOllamaRuntime {
  private generation = new AbortController();
  private pending?: Promise<string>;
  private owned?: ReturnType<typeof start>;
  private stopping?: Promise<void>;
  private quitting = false;

  constructor(
    private readonly deps = {
      probe,
      find: findInstalledOllama,
      start,
      timeoutMs: 15_000,
      pollMs: 200,
    },
  ) {}

  get signal(): AbortSignal {
    return this.generation.signal;
  }

  ensureReady(): Promise<string> {
    if (this.quitting) return Promise.reject(new LocalDecisionUnavailable("Exo is shutting down."));
    if (this.pending) return this.pending;
    const result = this.ready(this.signal).finally(() => {
      if (this.pending === result) this.pending = undefined;
    });
    this.pending = result;
    return result;
  }

  private async ready(generation: AbortSignal): Promise<string> {
    const signal = AbortSignal.any([generation, AbortSignal.timeout(this.deps.timeoutMs)]);
    const check = () => this.deps.probe(AbortSignal.any([signal, AbortSignal.timeout(2000)]));
    let child = this.owned;
    try {
      if (this.stopping) await untilCancelled(this.stopping, signal);
      const running = await check();
      signal.throwIfAborted();
      if (running) return running;
      child = this.owned;
      if (!child) {
        const bin = await untilCancelled(this.deps.find(), signal);
        signal.throwIfAborted();
        if (!bin)
          throw new LocalDecisionUnavailable(
            "Ollama CLI not found in a trusted installation. Install Ollama or start it manually, then retry.",
          );
        child = this.deps.start(bin);
        this.owned = child;
        const launched = child;
        void child.exited.then(() => {
          if (this.owned === launched) this.owned = undefined;
        });
      }
      while (true) {
        signal.throwIfAborted();
        const ready = await check();
        signal.throwIfAborted();
        if (ready) return ready;
        if (this.owned !== child) {
          throw new LocalDecisionUnavailable(
            "The installed Ollama CLI exited before becoming ready. Start Ollama manually and retry.",
          );
        }
        await delay(this.deps.pollMs, undefined, { signal });
      }
    } catch (error) {
      generation.throwIfAborted();
      if (child && this.owned === child) this.stopOwned();
      if (signal.aborted)
        throw new LocalDecisionUnavailable(
          "Ollama startup timed out or was cancelled. Check Ollama and retry.",
        );
      if (error instanceof LocalDecisionUnavailable) throw error;
      throw new LocalDecisionUnavailable(
        "Exo could not start the installed Ollama CLI. Start it manually and retry.",
      );
    }
  }

  stopOwned(): void {
    const child = this.owned;
    if (!child) return;
    this.owned = undefined;
    this.stopping = child.exited;
    child.stop();
    void child.exited.then(() => {
      if (this.stopping === child.exited) this.stopping = undefined;
    });
  }

  invalidate(): void {
    this.generation.abort(new Error("Analysis cancelled: provider changed or shutting down."));
    if (!this.quitting) this.generation = new AbortController();
    this.pending = undefined;
  }

  stop(): void {
    this.invalidate();
    this.stopOwned();
  }

  shutdown(): void {
    this.quitting = true;
    this.stop();
  }
}

export const localOllamaRuntime = new LocalOllamaRuntime();
