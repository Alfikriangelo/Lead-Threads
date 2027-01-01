import type {
  LeadAnalysisRecord,
  SearchParameters,
  SearchSchedule,
} from "@/lib/domain";

export type GoalAnalysisContext = {
  /** Canonical saved goal (or keyword-derived goal when no goal is set). */
  goal: string;
  planSummary: string | null;
  targetIntents: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  isGeneralGoal: boolean;
  isScheduled: boolean;
};

/** Collapses whitespace so stored and compared goal text stays canonical. */
export function normalizeGoalText(value: string | null | undefined): string {
  return (value ?? "").split(/\s+/).filter(Boolean).join(" ").trim();
}

/** Case-insensitive canonical comparison used for persisted goal_text binding. */
export function goalTextsMatch(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = normalizeGoalText(left).toLowerCase();
  const b = normalizeGoalText(right).toLowerCase();
  return a.length > 0 && a === b;
}

export function effectiveGoalText(
  goal: string | null | undefined,
  keywords: readonly string[] | null | undefined,
): string | null {
  const trimmedGoal = normalizeGoalText(goal);
  if (trimmedGoal) return trimmedGoal;
  const keywordText = (keywords ?? [])
    .map((keyword) => normalizeGoalText(keyword))
    .filter(Boolean)
    .join(", ");
  return keywordText || null;
}

export function goalContextForParameters(
  parameters: SearchParameters,
): GoalAnalysisContext | null {
  const explicitGoal = normalizeGoalText(parameters.goal);
  const isScheduled = parameters.schedule === true;
  // Manual keyword-only searches keep the legacy prefilter path; scheduled
  // histories derive their effective goal from keywords so they always get a
  // semantic LLM goal verdict.
  const goal =
    explicitGoal || isScheduled
      ? effectiveGoalText(parameters.goal, parameters.keywords)
      : null;
  if (!goal) return null;
  const plan = parameters.plan;
  const criteria = plan?.criteria;
  const relevantOnly = criteria?.relevantOnly === true;
  const isGeneralGoal =
    !relevantOnly && !hasWebsiteOrDeveloperTopic(goal);
  return {
    goal,
    planSummary: plan?.summary?.trim() ? plan.summary.trim() : null,
    targetIntents: [...(criteria?.intents ?? [])],
    includeKeywords: [...(criteria?.includeKeywords ?? [])],
    excludeKeywords: [...(criteria?.excludeKeywords ?? [])],
    isGeneralGoal,
    isScheduled,
  };
}

export function effectiveGoalForSchedule(
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
): string | null {
  return effectiveGoalText(schedule.goal, schedule.keywords);
}

const WEBSITE_OR_DEVELOPER_TOPIC =
  /\b(website|web site|landing page|landing|webapp|web app|web apps|aplikasi|web application|webpage|laman web|sistem|online store|toko online|toko daring|olshop|marketplace|e-?commerce|company profile|website perusahaan|web profil|wordpress|shopify|desain web|web design|web development|pengembangan web|jasa website|bikin website|bikinin website|buat website|pembuatan website|platform|dashboard|booking|reservasi|payment gateway|inventory|inventaris|inventori|stok|stock|gudang|warehouse|sku|barcode|purchase order|stock opname|multi[-\s]?(?:harga|price|user|cabang|gudang)|kasir|point of sale|software|erp|crm|otomatisasi|automation|aplikasi custom|sistem custom|aplikasi internal|sistem internal|web developer|developer web|pengembang web|pengembang aplikasi|programmer|developer|frontend|front-end|backend|back-end|fullstack|full stack|full-stack|software engineer|software developer|software house|mobile developer|app developer|react developer|nextjs developer|laravel developer|agensi web|web agency|digital agency|freelancer web|web freelancer)\b/i;

export function hasWebsiteOrDeveloperTopic(goal: string): boolean {
  return WEBSITE_OR_DEVELOPER_TOPIC.test(goal);
}

/** Only real LLM analyses can ever satisfy an auto-send gate. */
export function isLlmAnalysisProvenance(
  modelProvider: string | null | undefined,
): boolean {
  const provider = (modelProvider ?? "").trim().toLowerCase();
  if (!provider) return false;
  if (
    provider === "demo-heuristic" ||
    provider === "heuristic" ||
    provider === "template"
  ) {
    return false;
  }
  return provider.startsWith("groq:") || provider.startsWith("adaption:");
}

/**
 * Existing analysis can be reused only when its LLM verdict was made against
 * the current canonical goal. Heuristic/legacy/mismatched rows are re-analyzed.
 */
export function analysisNeedsReanalysisForGoal(
  analysis: LeadAnalysisRecord,
  goalText: string,
): boolean {
  if (!isLlmAnalysisProvenance(analysis.modelProvider)) return true;
  if (typeof analysis.goalMatch !== "boolean") return true;
  if (!goalTextsMatch(analysis.goalText, goalText)) return true;
  return false;
}

/** Auto-send requires an LLM positive verdict bound to the current goal. */
export function analysisMatchesScheduleGoal(
  analysis: Pick<
    LeadAnalysisRecord,
    "isRelevant" | "modelProvider" | "goalMatch" | "goalText"
  > | null | undefined,
  currentGoalText: string | null | undefined,
): boolean {
  if (!analysis) return false;
  if (!analysis.isRelevant) return false;
  if (!isLlmAnalysisProvenance(analysis.modelProvider)) return false;
  if (analysis.goalMatch !== true) return false;
  if (!goalTextsMatch(analysis.goalText, currentGoalText)) return false;
  return true;
}
