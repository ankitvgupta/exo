import Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "@playwright/test";
import { registerHooks } from "node:module";
import { _setClientForTesting } from "../../src/main/services/llm-service";
import { prior } from "./learner-fixture";

async function loadLearners() {
  const analysisUrl = new URL(
    "../../src/main/services/analysis-edit-learner.ts?offline-selection",
    import.meta.url,
  ).href;
  const draftUrl = new URL(
    "../../src/main/services/draft-edit-learner.ts?offline-selection",
    import.meta.url,
  ).href;
  const fixture = new URL("./learner-fixture.ts", import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === analysisUrl && specifier === "./draft-edit-learner") {
        return { shortCircuit: true, url: draftUrl };
      }
      if (
        (context.parentURL === analysisUrl || context.parentURL === draftUrl) &&
        (specifier === "../ipc/settings.ipc" || specifier === "../db")
      ) {
        return { shortCircuit: true, url: fixture };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const analysis: typeof import("../../src/main/services/analysis-edit-learner") = await import(
      analysisUrl
    );
    const draft: typeof import("../../src/main/services/draft-edit-learner") = await import(
      draftUrl
    );
    return { analysis, draft };
  } finally {
    hooks.deregister();
  }
}

const { analysis, draft } = await loadLearners();

function fictionalExtraction() {
  const memory = {
    scope: "global",
    scopeValue: null,
    content: "Use a single clear sentence.",
    emailContext: null,
  };
  return { content: [{ type: "text", text: JSON.stringify([memory]) }], usage: {} };
}

async function checkSelection(
  run: () => Promise<unknown>,
  prerequisite?: "extract" | "stream",
): Promise<void> {
  const blocked = new Error("Stopped at the offline client");
  const selected: boolean[] = [];
  const client = new Anthropic({
    apiKey: "offline-only",
    maxRetries: 0,
    fetch: async () => {
      throw blocked;
    },
  });
  let pending = prerequisite;
  Object.defineProperties(client.messages, {
    stream: {
      value() {
        if (pending !== "stream") throw blocked;
        pending = undefined;
        return {
          finalMessage: async () => fictionalExtraction(),
          async *[Symbol.asyncIterator]() {},
        };
      },
    },
    create: {
      value({ model }: { model: string }) {
        if (pending === "extract") {
          pending = undefined;
          return Promise.resolve(fictionalExtraction());
        }
        selected.push(model === "claude-sonnet-4-6");
        throw blocked;
      },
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
  expect(pending).toBeUndefined();
  expect(stopped).toBe(true);
  expect(selected).toEqual([true]);
}

test("selects Sonnet 4.6 when comparing a batch with prior guidance", async () => {
  await checkSelection(() =>
    draft.filterAgainstPromotedMemories(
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
    draft.consolidateMemoryScopes(
      { content: "Use a single clear sentence.", scope: "global", scopeValue: null },
      [prior],
      "fictional-account",
    ),
  );
});

test("selects Sonnet 4.6 after extracting analysis guidance", async () => {
  await checkSelection(
    () =>
      analysis.learnFromPriorityOverrideInferred({
        emailId: "fictional-id",
        accountId: "fictional-account",
        senderEmail: "person@example.invalid",
        senderDomain: "example.invalid",
        subject: "A fictional harbor visit",
        bodySnippet:
          "The imaginary blue starfish will arrive on Tuesday. Please review the fictional itinerary and choose a time for the visit.",
        originalNeedsReply: true,
        newNeedsReply: true,
      }),
    "extract",
  );
});

test("selects Sonnet 4.6 after extracting draft guidance", async () => {
  await checkSelection(
    () =>
      draft.learnFromDraftEdit({
        threadId: "fictional-thread",
        accountId: "fictional-account",
        sentBodyHtml:
          "Please meet the fictional crew beside the red lighthouse on Saturday. Bring a paper flag and confirm the time.",
        sentBodyText:
          "Please meet the fictional crew beside the red lighthouse on Saturday. Bring a paper flag and confirm the time.",
      }),
    "stream",
  );
});
