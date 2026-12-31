import { ipcMain, BrowserWindow } from "electron";
import { analyzeInboxEmail } from "../services/analyze-inbox-email";
import { withLlmCancellation } from "../services/llm-service";
import { InvalidLocalDecision, localOllamaRuntime } from "../services/local-ollama-runtime";
import { getEmail, saveAnalysis, getInboxEmails } from "../db";
import { getConfig } from "./settings.ipc";
import type { IpcResponse, DashboardEmail } from "../../shared/types";
import { DEMO_INBOX_EMAILS, DEMO_EXPECTED_ANALYSIS } from "../demo/fake-inbox";
import {
  learnFromPriorityOverrideWithReason,
  learnFromPriorityOverrideInferred,
} from "../services/analysis-edit-learner";
import { stripQuotedContent } from "../services/strip-quoted-content";
import { createLogger } from "../services/logger";

const log = createLogger("analysis-ipc");

const isTestMode = process.env.EXO_TEST_MODE === "true";
const isDemoMode = process.env.EXO_DEMO_MODE === "true";
const useFakeData = isTestMode || isDemoMode;

// Per-account learning queue to prevent race conditions on concurrent overrides
const learningQueues = new Map<string, Promise<void>>();

function enqueueLearn(accountId: string, fn: () => Promise<unknown>): void {
  const signal = localOllamaRuntime.signal;
  const prev = learningQueues.get(accountId) ?? Promise.resolve();
  const next: Promise<void> = prev.then(async () => {
    if (signal.aborted || getConfig().localAnalysisModel !== undefined) return;
    await withLlmCancellation(signal, fn).catch((err) => {
      if (!signal.aborted) log.error({ err }, "[Analysis] Learning failed");
    });
  });
  learningQueues.set(accountId, next);
  // Clean up completed promises to prevent memory leak
  next.then(() => {
    if (learningQueues.get(accountId) === next) {
      learningQueues.delete(accountId);
    }
  });
}

export function registerAnalysisIpc(): void {
  // Analyze a single email
  ipcMain.handle(
    "analysis:analyze",
    async (_, { emailId }: { emailId: string }): Promise<IpcResponse<DashboardEmail>> => {
      // In demo mode, return pre-computed analysis
      if (useFakeData) {
        const email = DEMO_INBOX_EMAILS.find((e) => e.id === emailId);
        if (!email) {
          return { success: false, error: "Email not found in demo data" };
        }

        const expectedAnalysis = DEMO_EXPECTED_ANALYSIS[emailId];
        if (!expectedAnalysis) {
          return { success: false, error: "No analysis available for this demo email" };
        }

        // Simulate a slight delay like real analysis would have
        await new Promise((resolve) => setTimeout(resolve, 500));

        const dashboardEmail: DashboardEmail = {
          ...email,
          analysis: {
            needsReply: expectedAnalysis.needsReply,
            reason: expectedAnalysis.reason,
            analyzedAt: Date.now(),
          },
        };

        return { success: true, data: dashboardEmail };
      }

      try {
        const email = getEmail(emailId);
        if (!email) {
          return { success: false, error: "Email not found" };
        }

        await analyzeInboxEmail(email);

        // Return updated email with analysis
        const updatedEmail = getEmail(emailId);
        if (!updatedEmail) {
          return { success: false, error: "Failed to retrieve updated email" };
        }

        return { success: true, data: updatedEmail };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    },
  );

  // Analyze multiple emails
  ipcMain.handle(
    "analysis:analyze-batch",
    async (_, { emailIds }: { emailIds: string[] }): Promise<IpcResponse<DashboardEmail[]>> => {
      // In demo mode, return pre-computed analysis for all
      if (useFakeData) {
        const results: DashboardEmail[] = [];
        for (const emailId of emailIds) {
          const email = DEMO_INBOX_EMAILS.find((e) => e.id === emailId);
          if (!email) continue;

          const expectedAnalysis = DEMO_EXPECTED_ANALYSIS[emailId];
          results.push({
            ...email,
            analysis: expectedAnalysis
              ? {
                  needsReply: expectedAnalysis.needsReply,
                  reason: expectedAnalysis.reason,
                  analyzedAt: Date.now(),
                }
              : undefined,
          });
        }
        return { success: true, data: results };
      }

      try {
        const localModel = getConfig().localAnalysisModel;
        const signal = localOllamaRuntime.signal;
        let invalid: InvalidLocalDecision | undefined;
        for (const emailId of emailIds) {
          signal.throwIfAborted();
          const email = getEmail(emailId);
          if (!email) continue;

          // Skip if already analyzed
          if (email.analysis) {
            continue;
          }

          try {
            await analyzeInboxEmail(email);
          } catch (analyzeError) {
            signal.throwIfAborted();
            if (analyzeError instanceof InvalidLocalDecision) {
              invalid = analyzeError;
              continue;
            }
            if (localModel !== undefined) throw analyzeError;
            log.error({ err: analyzeError }, `Failed to analyze email ${emailId}`);
            // Continue with other emails
          }
        }
        if (invalid) throw invalid;

        // Return only inbox emails to keep memory usage low
        return { success: true, data: getInboxEmails() };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    },
  );

  // Override an email's needs-reply classification and learn from the correction.
  // (Historical name "override-priority" kept for backwards compat — emails are now
  // simply Priority/Other, no high/medium/low.)
  ipcMain.handle(
    "analysis:override-priority",
    async (
      _,
      {
        emailId,
        newNeedsReply,
        reason,
      }: {
        emailId: string;
        newNeedsReply: boolean;
        reason?: string;
      },
    ): Promise<
      IpcResponse<{ analysisUpdated: boolean; analysis: NonNullable<DashboardEmail["analysis"]> }>
    > => {
      try {
        const email = getEmail(emailId);
        if (!email) {
          return { success: false, error: "Email not found" };
        }

        // Capture original analysis before overwriting
        const originalAnalysis = email.analysis;
        const originalNeedsReply = originalAnalysis?.needsReply ?? false;

        const local = getConfig().localAnalysisModel !== undefined;
        saveAnalysis(
          emailId,
          newNeedsReply,
          local ? reason?.trim() || "User override" : (originalAnalysis?.reason ?? "User override"),
        );
        const analysis = getEmail(emailId)?.analysis;
        if (!analysis) return { success: false, error: "Unable to load updated analysis" };
        if (local) return { success: true, data: { analysisUpdated: true, analysis } };

        log.info(
          `[Analysis] Needs-reply overridden for ${emailId}: ${originalNeedsReply} → ${newNeedsReply}`,
        );

        // Learn from the override in the background (don't block the UI)
        const accountId = email.accountId ?? "default";
        const senderMatch = email.from.match(/<([^>]+)>/) ?? email.from.match(/([^\s<]+@[^\s>]+)/);
        const senderEmail = senderMatch ? senderMatch[1].toLowerCase() : email.from.toLowerCase();
        const senderDomain = senderEmail.includes("@") ? senderEmail.split("@")[1] : "";

        // Truncate body for the learner
        const bodySnippet = stripQuotedContent(email.body ?? "").slice(0, 500);

        const sendLearnedEvent = (payload: {
          promoted: Array<{
            id: string;
            content: string;
            scope: string;
            scopeValue: string | null;
          }>;
          draftMemoriesCreated: number;
        }) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win) win.webContents.send("analysis-override:learned", payload);
        };

        if (reason && reason.trim()) {
          // Explicit reason → save directly as promoted memory
          enqueueLearn(accountId, async () => {
            const { memory, saved } = await learnFromPriorityOverrideWithReason({
              accountId,
              senderEmail,
              senderDomain,
              reason: reason.trim(),
              emailId,
            });
            if (saved) {
              sendLearnedEvent({
                promoted: [
                  {
                    id: memory.id,
                    content: memory.content,
                    scope: memory.scope,
                    scopeValue: memory.scopeValue ?? null,
                  },
                ],
                draftMemoriesCreated: 0,
              });
            }
          });
        } else {
          // No reason → infer patterns via Claude
          enqueueLearn(accountId, async () => {
            const result = await learnFromPriorityOverrideInferred({
              emailId,
              accountId,
              senderEmail,
              senderDomain,
              subject: email.subject,
              bodySnippet,
              originalNeedsReply,
              newNeedsReply,
            });
            if (result.promoted.length > 0 || result.draftMemoriesCreated > 0) {
              sendLearnedEvent(result);
            }
          });
        }

        return { success: true, data: { analysisUpdated: true, analysis } };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    },
  );
}
