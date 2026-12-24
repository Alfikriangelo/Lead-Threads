import "server-only";
import { randomUUID } from "node:crypto";
import { analyzePost, generateReply } from "@/lib/ai";
import { ApiError } from "@/lib/api";
import {
  applyLeadFilters,
  type LeadAnalysisRecord,
  type LeadDetail,
  type LeadListItem,
  type LeadRecord,
  type ReplySuggestionRecord,
} from "@/lib/domain";
import { getStore } from "@/lib/store";
import type {
  ImportInput,
  LeadListQuery,
  UpdateLeadInput,
} from "@/lib/validation";

export type LeadListResult = {
  items: LeadListItem[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
};

export async function listLeadsForUser(
  userId: string,
  query: LeadListQuery,
): Promise<LeadListResult> {
  const store = await getStore();
  const all = await store.listLeads(userId);
  const filtered = applyLeadFilters(all, {
    status: query.status,
    priority: query.priority,
    category: query.category,
    source: query.source,
    query: query.q,
  });
  const start = (query.page - 1) * query.limit;
  const items = filtered.slice(start, start + query.limit);
  return {
    items,
    page: query.page,
    limit: query.limit,
    total: filtered.length,
    hasMore: start + items.length < filtered.length,
  };
}

export async function getLeadForUser(
  userId: string,
  leadId: string,
): Promise<LeadDetail> {
  const store = await getStore();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  return lead;
}

export async function saveLeadForUser(
  userId: string,
  postId: string,
  analysisId: string,
): Promise<LeadRecord> {
  const store = await getStore();
  const post = await store.getPost(userId, postId);
  const analysis = await store.getAnalysis(userId, analysisId);
  if (!post || !analysis || analysis.postId !== postId) {
    throw new ApiError(
      "NOT_FOUND",
      "That post or analysis could not be found. Run the search again.",
      404,
    );
  }
  return store.createLead(userId, postId, analysisId);
}

export async function updateLeadForUser(
  userId: string,
  leadId: string,
  patch: UpdateLeadInput,
): Promise<LeadRecord> {
  const store = await getStore();
  const updated = await store.updateLead(userId, leadId, {
    status: patch.status,
    notes: patch.notes,
  });
  if (!updated) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  return updated;
}

export async function deleteLeadForUser(
  userId: string,
  leadId: string,
): Promise<void> {
  const store = await getStore();
  const deleted = await store.deleteLead(userId, leadId);
  if (!deleted) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
}

/**
 * Runs or reruns analysis for a saved lead. Updates the analysis record linked
 * to the post and returns the persisted assessment with model metadata.
 */
export async function analyzeLeadForUser(
  userId: string,
  leadId: string,
): Promise<LeadAnalysisRecord> {
  const store = await getStore();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  const { analysis, modelProvider, modelName, promptVersion } = await analyzePost({
    content: lead.post.content,
    authorIdentifier: lead.post.authorIdentifier,
    publishedAt: lead.post.publishedAt,
  });
  return store.upsertAnalysis({
    userId,
    postId: lead.postId,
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
    modelProvider,
    modelName,
    promptVersion,
  });
}

/**
 * Manual import: stores the pasted post, analyzes it with the active AI
 * provider, and saves it as a new lead. Missing optional metadata remains null.
 */
export async function importManualLead(
  userId: string,
  input: ImportInput,
): Promise<{ leadId: string; postId: string; analysisId: string }> {
  const store = await getStore();
  const publishedAt = input.publishedAt
    ? `${input.publishedAt}T12:00:00.000Z`
    : null;
  const retrievedAt = new Date().toISOString();

  const post = await store.upsertPost({
    userId,
    source: "manual",
    externalPostId: `manual-${randomUUID()}`,
    authorIdentifier: input.authorIdentifier ?? null,
    content: input.content,
    permalink: input.permalink ?? null,
    publishedAt,
    retrievedAt,
  });

  const { analysis, modelProvider, modelName, promptVersion } = await analyzePost({
    content: input.content,
    authorIdentifier: post.authorIdentifier,
    publishedAt: post.publishedAt,
  });

  const savedAnalysis = await store.upsertAnalysis({
    userId,
    postId: post.id,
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
    modelProvider,
    modelName,
    promptVersion,
  });

  const lead = await store.createLead(userId, post.id, savedAnalysis.id);
  return { leadId: lead.id, postId: post.id, analysisId: savedAnalysis.id };
}

export async function generateDraftReplyForLead(
  userId: string,
  leadId: string,
): Promise<ReplySuggestionRecord> {
  const store = await getStore();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  const draft = await generateReply({
    content: lead.post.content,
    authorIdentifier: lead.post.authorIdentifier,
    analysis: lead.analysis,
  });
  return store.createReply({
    userId,
    leadId,
    generatedContent: draft.content,
    modelProvider: draft.modelProvider,
  });
}
