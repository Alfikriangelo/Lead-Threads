import "server-only";
import type { AiAnalysis } from "@/lib/ai";
import type { LeadAnalysisRecord } from "@/lib/domain";
import type { DataStore } from "@/lib/store";

export type AnalysisProvenance = {
  modelProvider: string;
  modelName: string | null;
  promptVersion: string | null;
};

/** Persists a normalized analysis with provenance for the given post. */
export async function savePostAnalysis(
  store: DataStore,
  userId: string,
  postId: string,
  analysis: AiAnalysis,
  provenance: AnalysisProvenance,
): Promise<LeadAnalysisRecord> {
  return store.upsertAnalysis({
    userId,
    postId,
    isRelevant: analysis.isRelevant,
    classification: analysis.classification,
    postIntent: analysis.postIntent,
    topics: analysis.topics,
    intent: analysis.intent,
    businessContext: analysis.businessContext,
    requirements: analysis.requirements,
    intentScore: analysis.intentScore,
    relevanceScore: analysis.relevanceScore,
    specificityScore: analysis.specificityScore,
    opportunityScore: analysis.opportunityScore,
    score: analysis.score,
    priority: analysis.priority,
    explanation: analysis.explanation,
    suggestedReply: analysis.suggestedReply,
    goalMatch: analysis.goalMatch ?? null,
    goalMatchReason: analysis.goalMatchReason ?? null,
    goalText: analysis.goalText ?? null,
    modelProvider: provenance.modelProvider,
    modelName: provenance.modelName,
    promptVersion: provenance.promptVersion,
  });
}
