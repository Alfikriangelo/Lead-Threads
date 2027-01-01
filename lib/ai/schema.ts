import { z } from "zod";
import { THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { ensurePortfolioLink } from "./reply-text";
import {
  LEAD_CATEGORIES,
  POST_INTENTS,
  computeLeadScore,
  priorityFromScore,
  type LeadCategory,
  type PostIntent,
  type Priority,
} from "@/lib/domain";

/** Scores must be finite numbers within 0-100; out-of-range values fail validation. */
const rawScore = z.coerce.number().finite().min(0).max(100);

export const AI_PROMPT_VERSION = "v3.1";

export const rawAiAnalysisSchema = z
  .object({
    is_relevant: z.boolean(),
    category: z.enum(LEAD_CATEGORIES),
    post_intent: z.enum(POST_INTENTS),
    topics: z
      .array(z.string().trim().min(1).max(60))
      .max(8)
      .optional()
      .default([]),
    intent: z.string().trim().min(3).max(240),
    business_context: z.string().trim().max(400).nullable().optional(),
    requirements: z
      .array(z.string().trim().min(1).max(200))
      .max(12)
      .optional()
      .default([]),
    intent_score: rawScore,
    relevance_score: rawScore,
    specificity_score: rawScore,
    opportunity_score: rawScore,
    explanation: z.string().trim().min(3).max(800),
    suggested_reply: z.string().max(1200).nullable().optional(),
    goal_match: z.boolean().nullable().optional(),
    goal_match_reason: z.string().trim().max(240).nullable().optional(),
  })
  .strict();

export type RawAiAnalysis = z.output<typeof rawAiAnalysisSchema>;

export type AiAnalysis = {
  isRelevant: boolean;
  classification: LeadCategory;
  postIntent: PostIntent;
  topics: string[];
  intent: string;
  businessContext: string | null;
  requirements: string[];
  intentScore: number;
  relevanceScore: number;
  specificityScore: number;
  opportunityScore: number;
  score: number;
  priority: Priority;
  explanation: string;
  suggestedReply: string | null;
  /** LLM semantic verdict tied to the canonical saved goal. */
  goalMatch: boolean | null;
  goalMatchReason: string | null;
  /** Canonical goal text the verdict was made against. */
  goalText: string | null;
};

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function cleanText(value: string, max: number): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max - 3).trimEnd()}...` : compact;
}

function cleanRequirements(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const cleaned = cleanText(value, 180);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 10) break;
  }
  return result;
}

function cleanTopics(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const cleaned = cleanText(value, 60);
    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 8) break;
  }
  return result;
}

/**
 * Applies our own scoring formula and invariants regardless of what the model
 * returned, so category, relevance flag, score, and priority never disagree.
 * The underlying raw values have already passed strict 0-100 validation.
 */
export function normalizeAiAnalysis(raw: RawAiAnalysis): AiAnalysis {
  const rawCategory = raw.category;
  const isRelevant =
    raw.is_relevant &&
    rawCategory !== "Not Relevant" &&
    rawCategory !== "General Business Discussion";
  const classification: LeadCategory =
    rawCategory === "General Business Discussion"
      ? "General Business Discussion"
      : isRelevant
        ? rawCategory
        : "Not Relevant";
  const intentScore = clampScore(raw.intent_score);
  const relevanceScore = clampScore(raw.relevance_score);
  const specificityScore = clampScore(raw.specificity_score);
  const opportunityScore = clampScore(raw.opportunity_score);
  const weighted = computeLeadScore({
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
  });
  const score = isRelevant ? weighted : Math.min(weighted, 49);
  const priority: Priority = isRelevant ? priorityFromScore(score) : "Low";
  const suggested = raw.suggested_reply?.trim();
  const context = raw.business_context?.trim();

  return {
    isRelevant,
    classification,
    postIntent: raw.post_intent,
    topics: cleanTopics(raw.topics),
    intent: cleanText(raw.intent, 200),
    businessContext: context ? cleanText(context, 300) : null,
    requirements: cleanRequirements(raw.requirements),
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
    score,
    priority,
    explanation: cleanText(raw.explanation, 600),
    suggestedReply:
      isRelevant && suggested
        ? ensurePortfolioLink(suggested, THREADS_REPLY_MAX_CHARS)
        : null,
    goalMatch: typeof raw.goal_match === "boolean" ? raw.goal_match : null,
    goalMatchReason: raw.goal_match_reason
      ? cleanText(raw.goal_match_reason, 200)
      : null,
    goalText: null,
  };
}
