import {
  LEARNING_PROFILE_VERSION,
  isLeadCategory,
  isPostIntent,
  type LeadCategory,
  type LearnedPostExample,
  type LearnedPreferences,
} from "@/lib/domain";

/**
 * Pure preference normalization helpers. Kept free of Node/server imports so
 * client components can normalize legacy profiles without bundling server code.
 */

export const MAX_LEARNED_EXAMPLES_PER_CLASS = 25;
export const MAX_EXAMPLE_CONTENT_CHARS = 1_000;
export const MAX_LEARNING_KEYWORDS = 16;
export const MAX_RELEVANCE_CAUSES = 8;
export const MAX_RELEVANCE_CAUSE_CHARS = 200;

export function cleanExampleContent(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > MAX_EXAMPLE_CONTENT_CHARS
    ? `${compact.slice(0, MAX_EXAMPLE_CONTENT_CHARS - 3).trimEnd()}...`
    : compact;
}

export function cleanStringArray(
  value: unknown,
  options: { maxItems: number; maxLength: number },
): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(/\s+/g, " ").trim().slice(0, options.maxLength);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= options.maxItems) break;
  }
  return result;
}

function sanitizeExamples(value: unknown): LearnedPostExample[] {
  if (!Array.isArray(value)) return [];
  const result: LearnedPostExample[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.analysisId !== "string" ||
      typeof item.postId !== "string" ||
      typeof item.content !== "string" ||
      typeof item.classification !== "string" ||
      !isLeadCategory(item.classification)
    ) {
      continue;
    }
    const score =
      typeof item.score === "number" && Number.isFinite(item.score)
        ? Math.max(0, Math.min(100, Math.round(item.score)))
        : 0;
    result.push({
      analysisId: item.analysisId,
      postId: item.postId,
      content: cleanExampleContent(item.content),
      classification: item.classification,
      postIntent: isPostIntent(item.postIntent) ? item.postIntent : null,
      topics: cleanStringArray(item.topics, { maxItems: 8, maxLength: 60 }),
      requirements: cleanStringArray(item.requirements, {
        maxItems: 8,
        maxLength: 180,
      }),
      score,
      feedbackAt:
        typeof item.feedbackAt === "string" && item.feedbackAt
          ? item.feedbackAt
          : null,
    });
    if (result.length >= MAX_LEARNED_EXAMPLES_PER_CLASS) break;
  }
  return result;
}

export function emptyLearnedPreferences(): LearnedPreferences {
  return {
    version: LEARNING_PROFILE_VERSION,
    relevantCount: 0,
    irrelevantCount: 0,
    relevantExamples: [],
    irrelevantExamples: [],
    preferredKeywords: [],
    suppressedKeywords: [],
    preferredTopics: [],
    suppressedTopics: [],
    preferredCategories: [],
    relevanceCauses: [],
  };
}

/** Defensive normalizer for preferences loaded from JSON storage. */
export function normalizeLearnedPreferences(raw: unknown): LearnedPreferences {
  if (!raw || typeof raw !== "object") return emptyLearnedPreferences();
  const value = raw as Record<string, unknown>;
  const nonNegativeInt = (input: unknown): number =>
    typeof input === "number" && Number.isFinite(input)
      ? Math.max(0, Math.floor(input))
      : 0;
  const categories: LeadCategory[] = [];
  if (Array.isArray(value.preferredCategories)) {
    for (const item of value.preferredCategories) {
      if (isLeadCategory(item) && !categories.includes(item)) {
        categories.push(item);
      }
    }
  }
  return {
    version: LEARNING_PROFILE_VERSION,
    relevantCount: nonNegativeInt(value.relevantCount),
    irrelevantCount: nonNegativeInt(value.irrelevantCount),
    relevantExamples: sanitizeExamples(value.relevantExamples),
    irrelevantExamples: sanitizeExamples(value.irrelevantExamples),
    preferredKeywords: cleanStringArray(value.preferredKeywords, {
      maxItems: MAX_LEARNING_KEYWORDS,
      maxLength: 80,
    }),
    suppressedKeywords: cleanStringArray(value.suppressedKeywords, {
      maxItems: MAX_LEARNING_KEYWORDS,
      maxLength: 80,
    }),
    preferredTopics: cleanStringArray(value.preferredTopics, {
      maxItems: 16,
      maxLength: 60,
    }),
    suppressedTopics: cleanStringArray(value.suppressedTopics, {
      maxItems: 16,
      maxLength: 60,
    }),
    preferredCategories: categories,
    relevanceCauses: cleanStringArray(value.relevanceCauses, {
      maxItems: MAX_RELEVANCE_CAUSES,
      maxLength: MAX_RELEVANCE_CAUSE_CHARS,
    }),
  };
}
