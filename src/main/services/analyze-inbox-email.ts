import { getAccounts, getEmail, saveAnalysis } from "../db";
import { getConfig, getFeatureModelConfig } from "../ipc/settings.ipc";
import type { AnalysisResult, DashboardEmail, Email } from "../../shared/types";
import { EmailAnalyzer } from "./email-analyzer";
import { LocalDecisionAnalyzer } from "./local-decision-analyzer";

let localQueue = Promise.resolve();
const pending = new Map<string, Promise<AnalysisResult>>();

export function analyzeInboxEmail(
  email: DashboardEmail,
  caller: "inbox" | "draft" = "inbox",
): Promise<AnalysisResult> {
  const config = getConfig();
  const local = config.localAnalysisModel;
  const analyze = async (): Promise<AnalysisResult> => {
    if (getConfig().localAnalysisModel !== local) throw new Error("Analysis provider changed");
    const message: Email = {
      id: email.id,
      threadId: email.threadId,
      from: email.from,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      date: email.date,
      body: email.body ?? "",
      snippet: email.snippet,
    };
    const accounts = getAccounts();
    const account = email.accountId
      ? accounts.find((a) => a.id === email.accountId)
      : (accounts.find((a) => a.isPrimary) ?? accounts[0]);
    let result: AnalysisResult;
    if (local !== undefined) {
      if (!account) throw new Error("Local analysis requires a mailbox owner");
      result = await new LocalDecisionAnalyzer(local).analyze(message, account.email);
    } else {
      const { model, provider } = getFeatureModelConfig("analysis");
      const analyzer = new EmailAnalyzer(model, config.analysisPrompt, provider);
      result =
        caller === "draft"
          ? await analyzer.analyze(message)
          : await analyzer.analyze(message, account?.email, email.accountId);
    }
    if (getConfig().localAnalysisModel !== local) throw new Error("Analysis provider changed");
    const current = getEmail(email.id);
    if (!current || current.accountId !== email.accountId)
      throw new Error("Email no longer available");
    if (
      current.analysis?.analyzedAt !== email.analysis?.analyzedAt ||
      current.analysis?.needsReply !== email.analysis?.needsReply ||
      current.analysis?.reason !== email.analysis?.reason
    ) {
      if (!current.analysis) throw new Error("Analysis changed while processing");
      return { needs_reply: current.analysis.needsReply, reason: current.analysis.reason };
    }
    saveAnalysis(email.id, result.needs_reply, result.reason);
    return result;
  };

  if (local === undefined) return analyze();
  const key = JSON.stringify([local, email.accountId, email.id]);
  const existing = pending.get(key);
  if (existing) return existing;
  const run = localQueue.then(analyze).finally(() => pending.delete(key));
  pending.set(key, run);
  localQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
