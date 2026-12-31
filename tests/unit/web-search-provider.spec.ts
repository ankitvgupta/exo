import { expect, test } from "@playwright/test";
import { createWebSearchProvider } from "../../src/extensions/mail-ext-web-search/src/web-search-provider";
import { _setClientForTesting } from "../../src/main/services/llm-service";

test("opening an uncached sender respects the live lookup setting even with a key", async () => {
  let enabled = false;
  let requests = 0;
  const storage = { get: async () => null, set: async () => {}, delete: async () => {} };
  const provider = createWebSearchProvider(
    {
      extensionId: "mail-ext-web-search",
      extensionPath: "",
      storage,
      secrets: storage,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    },
    {
      getModelId: () => "test-model",
      getSearchConfig: () => ({
        enabled,
        provider: "anthropic",
        anthropicConfigured: true,
        exaApiKey: "",
      }),
      getParsingModelConfig: () => ({ provider: "anthropic", model: "test-model" }),
    },
  );
  const email = {
    id: "example",
    threadId: "example",
    subject: "",
    from: "Example <sender@example.invalid>",
    to: "recipient@example.invalid",
    date: "2026-01-01",
  };
  _setClientForTesting({
    messages: {
      async create() {
        requests++;
        return {
          content: [{ type: "text", text: '{"name":"Example","summary":"Example sender"}' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
    },
  });
  try {
    expect(await provider.enrich(email, [])).toBeNull();
    expect(requests).toBe(0);
    enabled = true;
    expect(await provider.enrich(email, [])).not.toBeNull();
    expect(requests).toBe(1);
    enabled = false;
    expect(await provider.enrich(email, [])).toBeNull();
    expect(requests).toBe(1);
  } finally {
    _setClientForTesting(null);
  }
});
