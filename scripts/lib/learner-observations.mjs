import { z } from "zod";

export const revision = z.string().regex(/^[0-9a-f]{40}$/);
export const challenge = z.strictObject({
  head: revision,
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
});

const sites = ["batch", "single", "analysis", "draft"];
const observation = z.strictObject({
  site: z.enum(sites),
  model: z.literal("claude-sonnet-4-6"),
  blocked: z.literal(true),
});

export const observations = z
  .array(observation)
  .length(sites.length)
  .refine((rows) => rows.every(({ site }, index) => site === sites[index]));

export function readReceipt(text, request) {
  if (!/^[\x20-\x7e]+\n$/.test(text)) throw new Error("Invalid selection receipt framing");
  const response = challenge.extend({ sites: observations }).parse(JSON.parse(text));
  if (response.head !== request.head || response.nonce !== request.nonce) {
    throw new Error("Selection receipt does not match this invocation");
  }
  return response.sites;
}
