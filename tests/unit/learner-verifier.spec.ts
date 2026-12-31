import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "@playwright/test";
import { readReceipt } from "../../scripts/lib/learner-observations.mjs";
import { learnerVerifier } from "../../scripts/lib/learner-verifier.mjs";

const request = { head: "a".repeat(40), nonce: "b".repeat(64) };
const diff = {
  sha: request.head,
  files: [
    "src/main/services/analysis-edit-learner.ts",
    "src/main/services/draft-edit-learner.ts",
    "tests/unit/learner-model-selection.spec.ts",
  ].join("\n"),
};

test("offers only the no-argument action for demo learner verification", async () => {
  expect(learnerVerifier(diff, "real")).toBeUndefined();
  expect(
    learnerVerifier({ ...diff, files: "tests/unit/learner-model-selection.spec.ts" }, "demo"),
  ).toBeUndefined();
  const verifier = learnerVerifier(diff, "demo");
  if (!verifier) throw new Error("Missing offline verifier");
  const client = new Client({ name: "offline-test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(left), verifier.servers.learner.instance.connect(right)]);
  try {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("observe_selection");
    expect(tools[0].inputSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    const invalid = await client.callTool({
      name: "observe_selection",
      arguments: { head: request.head },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.content).toEqual([]);
    verifier.recordResult("mcp__chrome-devtools__take_snapshot");
    verifier.recordResult("mcp__learner__observe_selection");
    expect(() => verifier.requireEvidence()).toThrow();
  } finally {
    await client.close();
  }
});

test("accepts only a fresh complete receipt and rejects stale or ambiguous observations", () => {
  const sites = ["batch", "single", "analysis", "draft"].map((site) => ({
    site,
    model: "claude-sonnet-4-6",
    blocked: true,
  }));
  const receipt = { ...request, sites };
  const encode = (record: unknown) => JSON.stringify(record) + "\n";
  expect(readReceipt(encode(receipt), request)).toEqual(sites);
  for (const invalid of [
    { ...receipt, head: "c".repeat(40) },
    { ...receipt, nonce: "d".repeat(64) },
    { ...receipt, sites: sites.slice(1) },
    { ...receipt, sites: [sites[1], ...sites.slice(1)] },
    { ...receipt, sites: [{ ...sites[0], model: "other" }, ...sites.slice(1)] },
    { ...receipt, sites: [{ ...sites[0], blocked: false }, ...sites.slice(1)] },
    { ...receipt, sites: [{ ...sites[0], extra: "unexpected" }, ...sites.slice(1)] },
    { ...receipt, extra: "unexpected" },
  ])
    expect(() => readReceipt(encode(invalid), request)).toThrow();
});
