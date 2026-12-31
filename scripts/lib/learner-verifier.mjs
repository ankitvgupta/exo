import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { readReceipt, revision } from "./learner-observations.mjs";

const descriptor = {
  name: "observe_selection",
  description:
    "Run the four public learner cases offline and observe model selection and whether sending was blocked. This does not exercise browser interactions or live delivery.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

async function observe(head) {
  const path = process.env.EXO_LEARNER_SELECTION_SOCKET;
  if (!path?.startsWith("/") || path.includes("\0")) throw new Error("No selection dispatcher");
  const request = { head: revision.parse(head), nonce: randomBytes(32).toString("hex") };
  const socket = createConnection({ path });
  const deadline = setTimeout(
    () => socket.destroy(new Error("Selection dispatcher timed out")),
    60_000,
  );
  try {
    socket.end(JSON.stringify(request) + "\n");
    let text = "";
    for await (const chunk of socket) {
      if (text.length + chunk.length > 1024) throw new Error("Oversized selection receipt");
      text += chunk.toString("utf8");
    }
    return readReceipt(text, request);
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }
}

export function learnerVerifier(diff, dataMode) {
  const files = diff.files.split("\n");
  if (
    dataMode !== "demo" ||
    !files.includes("tests/unit/learner-model-selection.spec.ts") ||
    !files.some(
      (file) =>
        file === "src/main/services/analysis-edit-learner.ts" ||
        file === "src/main/services/draft-edit-learner.ts",
    )
  )
    return;

  const server = createSdkMcpServer({ name: "learner" });
  const protocol = server.instance.server;
  protocol.registerCapabilities({ tools: {} });
  protocol.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [descriptor] }));
  let started = false;
  let complete = false;
  let browser = false;
  let delivered = false;
  protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (
      started ||
      params.name !== descriptor.name ||
      !params.arguments ||
      Object.keys(params.arguments).length
    ) {
      return { isError: true, content: [] };
    }
    started = true;
    try {
      const sites = await observe(diff.sha);
      complete = true;
      return { content: [{ type: "text", text: JSON.stringify(sites) }] };
    } catch {
      return { isError: true, content: [] };
    }
  });
  return {
    servers: { learner: server },
    recordResult(name) {
      if (/^mcp__chrome-devtools__(?:take_snapshot|take_screenshot|evaluate_script)$/.test(name))
        browser = true;
      if (name === "mcp__learner__observe_selection" && complete) delivered = true;
    },
    requireEvidence() {
      if (!browser || !delivered)
        throw new Error("Incomplete browser or learner selection evidence");
    },
  };
}
