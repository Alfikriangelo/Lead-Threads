import "server-only";
import type { SearchPlan } from "@/lib/domain";
import { getGroqConfig } from "@/lib/env";
import { recordMetric } from "@/lib/observability";
import {
  balancePlanCriteriaLanguages,
  balancePlanLanguages,
  normalizeRawSearchPlan,
  planSearchWithRules,
} from "@/lib/search-plan";
import { AiError } from "./errors";
import { planSearchWithGroq, type GroqDeps } from "./groq";

export type PlanSearchInput = {
  goal: string;
  keywords?: readonly string[];
  maxQueries: number;
};

/**
 * Turns a natural-language goal into connector queries and match criteria.
 * Uses Groq when configured; any failure or missing key falls back to the
 * deterministic rules planner so a search is never blocked by planning.
 */
export async function planSearch(
  input: PlanSearchInput,
  options: { groqDeps?: GroqDeps } = {},
): Promise<SearchPlan> {
  const fallbackPlan = (): SearchPlan => {
    recordMetric("search_plan_rules_total");
    return planSearchWithRules(input);
  };
  const { apiKey, model } = getGroqConfig();
  if (!apiKey) return fallbackPlan();

  try {
    const raw = await planSearchWithGroq(input, apiKey, model, {
      maxAttempts: 1,
      rateLimitMaxAttempts: 1,
      providerErrorMaxAttempts: 1,
      ...options.groqDeps,
    });
    const plan = normalizeRawSearchPlan(raw, {
      maxQueries: input.maxQueries,
      keywords: input.keywords,
    });
    if (!plan) {
      throw new AiError(
        "invalid_response",
        "The AI returned a search plan in an unexpected format. Please try again.",
      );
    }
    const rulesPlan = planSearchWithRules(input);
    const balancedPlan = balancePlanCriteriaLanguages(
      balancePlanLanguages(plan, rulesPlan, input.goal, input.maxQueries),
      rulesPlan,
    );
    recordMetric("search_plan_ai_total");
    return balancedPlan;
  } catch (error) {
    recordMetric("search_plan_fallback_total");
    if (error instanceof AiError) {
      recordMetric(`search_plan_fallback_${error.code}_total`);
    }
    return fallbackPlan();
  }
}
