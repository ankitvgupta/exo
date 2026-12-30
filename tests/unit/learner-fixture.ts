export const prior: Parameters<
  typeof import("../../src/main/services/draft-edit-learner").filterAgainstPromotedMemories
>[1][number] = {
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

const unexpectedWrite = (): never => {
  throw new Error("Unexpected fixture write");
};

export const getFeatureModelConfig = () => ({
  anthropicApiKey: "offline-only",
  provider: "anthropic",
});
export const getDraftMemories = () => [prior];
export const getMemories = () => [];
export const getConfig = () => ({ anthropicApiKey: "offline-only", provider: "anthropic" });
export const getThreadDraftBody = () => ({
  draftBody: "Meet the imaginary blue starfish on Tuesday.",
  subject: "A fictional harbor visit",
  fromAddress: "person@example.invalid",
});
export const getDatabase = () => [];
export const saveDraftMemory = unexpectedWrite;
export const incrementDraftMemoryVote = unexpectedWrite;
export const deleteDraftMemory = unexpectedWrite;
export const evictOldestDraftMemories = unexpectedWrite;
export const saveMemory = unexpectedWrite;
export const deleteMemory = unexpectedWrite;
