import "server-only";
import type {
  LearnedPreferences,
  SearchPlan,
  SearchPostLanguage,
} from "@/lib/domain";
import { getAiProviderConfig } from "@/lib/env";
import { recordMetric } from "@/lib/observability";
import {
  applyLearnedPreferencesToPlan,
  balancePlanCriteriaLanguages,
  balancePlanLanguages,
  ensureInventoryBuyerQueries,
  ensureInventoryCriteria,
  isBuyerIntentQuery,
  normalizeRawSearchPlan,
  planSearchWithRules,
  rotateQueriesDeterministically,
  topUpBuyerPlanQueries,
} from "@/lib/search-plan";
import { AiError } from "./errors";
import { planSearchWithGroq, type GroqDeps } from "./groq";
import { getAiRequestLimiter } from "./limiter";

export type PlanSearchInput = {
  goal: string;
  keywords?: readonly string[];
  maxQueries: number;
  language?: SearchPostLanguage;
  /** Deterministic seed used by scheduled runs to rotate query choices. */
  rotationSeed?: number;
  /** Learned Relevant / Not relevant signals used to personalize the plan. */
  preferences?: LearnedPreferences | null;
};

/**
 * Turns a natural-language goal into connector queries and match criteria.
 * Uses the configured LLM provider (Adaption when available, else Groq); any
 * failure or missing key falls back to the deterministic rules planner so a
 * search is never blocked by planning.
 */
export async function planSearch(
  input: PlanSearchInput,
  options: { groqDeps?: GroqDeps } = {},
): Promise<SearchPlan> {
  const language = input.language ?? "all";
  const plannerInput = { ...input, language };
  const fallbackPlan = (): SearchPlan => {
    recordMetric("search_plan_rules_total");
    return planSearchWithRules(plannerInput);
  };
  const config = getAiProviderConfig();
  if (!config) return fallbackPlan();
  const { apiKeys, model, fallbackModels, provider, baseUrl } = config;

  const limiter =
    options.groqDeps?.rateLimiter === undefined
      ? getAiRequestLimiter()
      : options.groqDeps.rateLimiter;
  if (limiter?.isSaturated?.(2_000)) {
    recordMetric("search_plan_quota_skipped_total");
    return fallbackPlan();
  }

  try {
    const raw = await planSearchWithGroq(plannerInput, apiKeys, model, {
      provider,
      baseUrl,
      fallbackModels,
      maxAttempts: 1,
      rateLimitMaxAttempts: 1,
      providerErrorMaxAttempts: 1,
      ...options.groqDeps,
    });
    const rulesPlan = planSearchWithRules(plannerInput);
    const plan = normalizeRawSearchPlan(raw, {
      maxQueries: input.maxQueries,
      keywords: input.keywords,
      language,
      genericQueries: rulesPlan.queries.filter(isBuyerIntentQuery),
    });
    if (!plan) {
      throw new AiError(
        "invalid_response",
        "The AI returned a search plan in an unexpected format. Please try again.",
      );
    }
    const balancedPlan = ensureInventoryCriteria(
      ensureInventoryBuyerQueries(
        balancePlanCriteriaLanguages(
          topUpBuyerPlanQueries(
            balancePlanLanguages(
              plan,
              rulesPlan,
              input.goal,
              input.maxQueries,
              language,
              input.keywords,
            ),
            rulesPlan,
            input.maxQueries,
            language,
          ),
          rulesPlan,
        ),
        rulesPlan,
        input.maxQueries,
        language,
        input.keywords ?? [],
      ),
      rulesPlan,
    );
    const personalizedPlan = applyLearnedPreferencesToPlan(
      balancedPlan,
      input.preferences,
      { maxQueries: input.maxQueries, language },
    );
    const rotatedPlan =
      input.rotationSeed === undefined
        ? personalizedPlan
        : {
            ...personalizedPlan,
            queries: rotateQueriesDeterministically(
              personalizedPlan.queries,
              input.rotationSeed,
            ),
          };
    recordMetric("search_plan_ai_total");
    return rotatedPlan;
  } catch (error) {
    recordMetric("search_plan_fallback_total");
    if (error instanceof AiError) {
      recordMetric(`search_plan_fallback_${error.code}_total`);
    }
    return fallbackPlan();
  }
}
