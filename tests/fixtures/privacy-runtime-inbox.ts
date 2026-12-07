export const DEMO_INBOX_EMAILS = [
  {
    id: "synthetic-runtime-message",
    threadId: "synthetic-runtime-thread",
    subject: "Indigo Paper Lab receipt",
    from: "studio@example.invalid",
    to: "recipient@example.invalid",
    date: "2025-01-01T12:00:00Z",
    body: "Synthetic runtime receipt for Indigo Paper Lab.",
    snippet: "Synthetic runtime receipt.",
    labelIds: ["INBOX"],
  },
];
export const DEMO_STYLE_SEED_EMAILS: typeof DEMO_INBOX_EMAILS = [];
export const DEMO_EXPECTED_ANALYSIS: Record<string, { needsReply: boolean; reason: string }> = {};
export const DEMO_DRAFT_RESPONSES: Record<string, string> = {};
