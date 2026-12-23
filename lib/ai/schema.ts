import { z } from "zod";
import {
  LEAD_CATEGORIES,
  computeLeadScore,
  priorityFromScore,
  type LeadCategory,
  type Priority,
} from "@/lib/domain";

/** Scores must be finite numbers within 0-100; out-of-range values fail validation. */
const rawScore = z.coerce.number().finite().min(0).max(100);

export const AI_PROMPT_VERSION = "v2.2";

export const rawAiAnalysisSchema = z
  .object({
    is_relevant: z.boolean(),
    category: z.enum(LEAD_CATEGORIES),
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
  })
  .strict();

export type RawAiAnalysis = z.output<typeof rawAiAnalysisSchema>;

export type AiAnalysis = {
  isRelevant: boolean;
  classification: LeadCategory;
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

/**
 * Applies our own scoring formula and invariants regardless of what the model
 * returned, so category, relevance flag, score, and priority never disagree.
 * The underlying raw values have already passed strict 0-100 validation.
 */
export function normalizeAiAnalysis(raw: RawAiAnalysis): AiAnalysis {
  const isRelevant = raw.is_relevant && raw.category !== "Not Relevant";
  const classification: LeadCategory = isRelevant ? raw.category : "Not Relevant";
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
      isRelevant && suggested ? cleanText(suggested, 600) : null,
  };
}
