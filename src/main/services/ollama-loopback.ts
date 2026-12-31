import { Agent, request, type IncomingMessage } from "node:http";
import type { LocalAnalysisRun } from "../../shared/types";

// A private Agent never consults the process-wide proxy-aware global Agent.
const agent = new Agent();

export async function requestOllama(
  path: "/api/version" | "/api/tags" | "/v1/systemone",
  signal: AbortSignal,
  payload?: object,
  onResponse?: (request: LocalAnalysisRun["lastRequest"]) => void,
): Promise<unknown> {
  const target = { hostname: "127.0.0.1", port: 11434, path, method: payload ? "POST" : "GET" };
  const started = performance.now();
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        ...target,
        agent,
        signal,
        headers: payload ? { "Content-Type": "application/json" } : {},
      },
      resolve,
    );
    req.on("error", reject);
    req.once("upgrade", (_, socket) => {
      socket.destroy();
      reject(new Error("Unexpected HTTP upgrade"));
    });
    req.end(payload ? JSON.stringify(payload) : undefined);
  });
  try {
    if (response.statusCode !== 200) throw new Error("Unexpected HTTP status");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      if (!Buffer.isBuffer(chunk)) throw new Error("Invalid body");
      size += chunk.byteLength;
      if (size > 1024 * 1024) throw new Error("Oversized response");
      chunks.push(chunk);
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    onResponse?.({
      ...target,
      statusCode: response.statusCode,
      durationMs: Math.round(performance.now() - started),
    });
    return data;
  } finally {
    response.destroy();
  }
}
