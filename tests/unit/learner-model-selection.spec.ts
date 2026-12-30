import Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "@playwright/test";
import { registerHooks } from "node:module";
import { _setClientForTesting } from "../../src/main/services/llm-service";

async function loadLearner() {
  const url = new URL(
    "../../src/main/services/draft-edit-learner.ts?offline-selection",
    import.meta.url,
  ).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "../ipc/settings.ipc" && context.parentURL === url) {
        return {
          shortCircuit: true,
          url: "data:text/javascript,export function getConfig() { return { anthropicApiKey: 'offline-only' } }",
        };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const learner: typeof import("../../src/main/services/draft-edit-learner") = await import(url);
    return learner;
  } finally {
    hooks.deregister();
  }
}

const { filterAgainstPromotedMemories, consolidateMemoryScopes } = await loadLearner();

const prior: Parameters<typeof filterAgainstPromotedMemories>[1][number] = {
  id: "fictional-prior",
  accountId: "fictional-account",
  scope: "global",
  scopeValue: null,
  content: "Prefer short sentences.",
  source: "manual",
  enabled: true,
  memoryType: "analysis",
  createdAt: 1,
  updatedAt: 1,
};

async function checkSelection(run: () => Promise<unknown>): Promise<void> {
  const blocked = new Error("Stopped at the offline client");
  const selected: boolean[] = [];
  const client = new Anthropic({
    apiKey: "offline-only",
    maxRetries: 0,
    fetch: async () => {
      throw blocked;
    },
  });
  Object.defineProperty(client.messages, "create", {
    value({ model }: { model: string }) {
      selected.push(model === "claude-sonnet-4-6");
      throw blocked;
    },
  });
  _setClientForTesting(client);
  let stopped = false;
  const env = process.env;
  try {
    process.env = { ...env, EXO_DEMO_MODE: "false", EXO_TEST_MODE: "false" };
    await run();
  } catch (error) {
    stopped = error === blocked;
  } finally {
    process.env = env;
    _setClientForTesting(null);
  }
  expect(stopped).toBe(true);
  expect(selected).toEqual([true]);
}

test("selects Sonnet 4.6 when comparing a batch with prior guidance", async () => {
  await checkSelection(() =>
    filterAgainstPromotedMemories(
      [
        {
          scope: "global",
          scopeValue: null,
          content: "Use a single clear sentence.",
          emailContext: null,
        },
      ],
      [prior],
    ),
  );
});

test("selects Sonnet 4.6 when comparing one item with prior guidance", async () => {
  await checkSelection(() =>
    consolidateMemoryScopes(
      { content: "Use a single clear sentence.", scope: "global", scopeValue: null },
      [prior],
      "fictional-account",
    ),
  );
});
