import "server-only";
import type { LearnedPreferences, LocalBusinessLeadRecord } from "@/lib/domain";
import {
  getAiProviderConfig,
  isAiHeuristicFallbackEnabled,
  type AiProviderConfig,
} from "@/lib/env";
import {
  buildLocalLeadOutreachMessage,
  getLocalLeadDemoUrl,
  getLocalLeadGreeting,
  isUsableGeneratedLocalLeadOutreachMessage,
  normalizeGeneratedLocalLeadOutreachMessage,
} from "@/lib/local-lead-outreach";
import { calibrateAnalysisWithLearning } from "@/lib/learning";
import { recordMetric } from "@/lib/observability";
import { THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { AiError } from "./errors";
import { normalizeGoalText, type GoalAnalysisContext } from "./goal";
import {
  analyzeWithGroq,
  generateLocalOutreachMessageWithGroq,
  generateReplyWithGroq,
  type GroqDeps,
} from "./groq";
import {
  analyzeHeuristic,
  applyContentAwareGuards,
  generateHeuristicReply,
  type AnalyzeInput,
} from "./heuristic";
import {
  ensurePortfolioLink,
  replyMatchesPostLanguage,
} from "./reply-text";
import {
  AI_PROMPT_VERSION,
  normalizeAiAnalysis,
  type AiAnalysis,
  type RawAiAnalysis,
} from "./schema";

export type { AiAnalysis, AnalyzeInput };
export { AiError, AI_PROMPT_VERSION };
export { planSearch } from "./planner";

export type LocalLeadOutreachLead = Pick<
  LocalBusinessLeadRecord,
  | "name"
  | "category"
  | "address"
  | "websiteUrl"
  | "websiteStatus"
  | "rating"
  | "reviewCount"
  | "businessStatus"
>;

/**
 * Generates a WhatsApp outreach message from the Google Maps business data via
 * Groq, with a deterministic Indonesian template fallback when the provider is
 * not configured, rate-limited, or returns unusable output.
 */
export async function generateLocalLeadOutreach(
  lead: LocalLeadOutreachLead,
  options: {
    now?: Date;
    forceTemplate?: boolean;
    fallbackToTemplate?: boolean;
    groqDeps?: GroqDeps;
  } = {},
): Promise<{
  message: string;
  modelProvider: string;
  source: "ai" | "template";
}> {
  const now = options.now ?? new Date();
  const demoUrl = getLocalLeadDemoUrl(lead);
  const templateMessage = () => buildLocalLeadOutreachMessage(lead, { now });
  const provider = getAiProviderInfo();
  if (provider.kind === "heuristic" || options.forceTemplate) {
    return {
      message: templateMessage(),
      modelProvider: "template",
      source: "template",
    };
  }

  const config = getAiProviderConfig();
  if (!config) {
    return {
      message: templateMessage(),
      modelProvider: "template",
      source: "template",
    };
  }
  let usedModel = config.model;
  try {
    const raw = await generateLocalOutreachMessageWithGroq(
      { lead, greeting: getLocalLeadGreeting(now), demoUrl },
      config.apiKeys,
      config.model,
      {
        provider: config.provider,
        baseUrl: config.baseUrl,
        fallbackModels: config.fallbackModels,
        // Interactive generation should fail over quickly rather than sleep
        // through long provider rate-limit windows.
        rateLimitMaxAttempts: 1,
        ...options.groqDeps,
        onModelUsed: (model) => {
          usedModel = model;
          options.groqDeps?.onModelUsed?.(model);
        },
      },
    );
    const message = normalizeGeneratedLocalLeadOutreachMessage(raw, demoUrl);
    if (!isUsableGeneratedLocalLeadOutreachMessage(message, demoUrl)) {
      throw new AiError(
        "invalid_response",
        "The AI returned an unusable WhatsApp message. Please try again.",
      );
    }
    return {
      message,
      modelProvider:
        usedModel === provider.model
          ? provider.name
          : `${provider.kind}:${usedModel}`,
      source: "ai",
    };
  } catch (error) {
    if (error instanceof AiError && error.deadlineExhausted) throw error;
    const fallbackEnabled =
      options.fallbackToTemplate ?? isAiHeuristicFallbackEnabled();
    if (fallbackEnabled && error instanceof AiError) {
      recordMetric("local_outreach_template_fallbacks_total");
      return {
        message: templateMessage(),
        modelProvider: "template",
        source: "template",
      };
    }
    throw error;
  }
}

export type AiProviderInfo = {
  kind: "adaption" | "groq" | "heuristic";
  /** Stored on analysis rows for provenance. */
  name: string;
  model: string;
  promptVersion: string;
};

export function getAiProviderInfo(): AiProviderInfo {
  const config = getAiProviderConfig();
  if (config) {
    return {
      kind: config.provider,
      name: `${config.provider}:${config.model}`,
      model: config.model,
      promptVersion: AI_PROMPT_VERSION,
    };
  }
  return {
    kind: "heuristic",
    name: "demo-heuristic",
    model: "heuristic",
    promptVersion: AI_PROMPT_VERSION,
  };
}

export type AnalyzePostResult = {
  analysis: AiAnalysis;
  modelProvider: string;
  modelName: string;
  promptVersion: string;
};

function fixReplyLanguage(
  analysis: AiAnalysis,
  content: string,
): AiAnalysis {
  if (
    analysis.isRelevant &&
    analysis.suggestedReply &&
    !replyMatchesPostLanguage(content, analysis.suggestedReply)
  ) {
    return {
      ...analysis,
      suggestedReply: ensurePortfolioLink(
        generateHeuristicReply({
          category: analysis.classification,
          input: { content },
        }),
        THREADS_REPLY_MAX_CHARS,
      ),
    };
  }
  return analysis;
}

/**
 * The LLM's relevance/suitability verdict is authoritative when a real model
 * analyzed the post. Only deterministic reply-language and portfolio-link
 * guarantees are enforced here; local guards and learned calibration must not
 * override or gate the model's decision.
 */
function finalizeLlmAnalysis(
  analysis: AiAnalysis,
  content: string,
): AiAnalysis {
  if (analysis.goalMatch !== null) return analysis;
  return fixReplyLanguage(analysis, content);
}

/**
 * Applies learned calibration and then deterministic non-buyer guards to the
 * local heuristic analyzer so its fallback output stays conservative.
 */
function finalizeHeuristicAnalysis(
  analysis: AiAnalysis,
  content: string,
  learningPreferences: LearnedPreferences | null,
): AiAnalysis {
  if (analysis.goalMatch !== null) return analysis;
  const guarded = applyContentAwareGuards(
    calibrateAnalysisWithLearning(analysis, content, learningPreferences),
    content,
  );
  return fixReplyLanguage(guarded, content);
}

function providerRuntimeDeps(config: AiProviderConfig): GroqDeps {
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
  };
}

/**
 * Analyzes a post with Groq when GROQ_API_KEY or GROQ_API_KEYS is configured,
 * otherwise with the deterministic local heuristic. Demo seeding can force
 * the heuristic.
 */
export async function analyzePost(
  input: AnalyzeInput,
  options: {
    forceHeuristic?: boolean;
    fallbackHeuristicOnRateLimit?: boolean;
    groqDeps?: GroqDeps;
    learningPreferences?: LearnedPreferences | null;
    /** Optional real-world reply outcome guidance appended after the post. */
    qualityContext?: string | null;
    /** Saved search goal (or keyword-derived goal) for semantic goal matching. */
    goalContext?: GoalAnalysisContext | null;
  } = {},
): Promise<AnalyzePostResult> {
  const provider = getAiProviderInfo();
  const learningPreferences = options.learningPreferences ?? null;
  const goalContext = options.goalContext ?? null;
  if (options.forceHeuristic) {
    return {
      analysis: finalizeHeuristicAnalysis(
        analyzeHeuristic(input),
        input.content,
        learningPreferences,
      ),
      modelProvider: "demo-heuristic",
      modelName: "heuristic",
      promptVersion: AI_PROMPT_VERSION,
    };
  }
  if (provider.kind === "heuristic") {
    if (goalContext) {
      throw new AiError(
        "not_configured",
        "The AI service is not configured.",
      );
    }
    return {
      analysis: finalizeHeuristicAnalysis(
        analyzeHeuristic(input),
        input.content,
        learningPreferences,
      ),
      modelProvider: "demo-heuristic",
      modelName: "heuristic",
      promptVersion: AI_PROMPT_VERSION,
    };
  }

  const config = getAiProviderConfig();
  if (!config) {
    throw new AiError("not_configured", "The AI service is not configured.");
  }
  let usedModel = config.model;
  try {
    const raw: RawAiAnalysis = await analyzeWithGroq(
      {
        ...input,
        learningPreferences,
        qualityContext: options.qualityContext,
        goalContext,
      },
      config.apiKeys,
      config.model,
      {
        ...providerRuntimeDeps(config),
        fallbackModels: config.fallbackModels,
        ...options.groqDeps,
        onModelUsed: (model) => {
          usedModel = model;
          options.groqDeps?.onModelUsed?.(model);
        },
      },
    );
    const normalized = normalizeAiAnalysis(raw);
    if (goalContext) {
      if (typeof normalized.goalMatch !== "boolean") {
        throw new AiError(
          "invalid_response",
          "The AI did not return a goal match verdict. Please try again.",
        );
      }
      normalized.goalText = normalizeGoalText(goalContext.goal) || null;
    } else {
      normalized.goalMatch = null;
      normalized.goalMatchReason = null;
      normalized.goalText = null;
    }
    return {
      analysis: finalizeLlmAnalysis(normalized, input.content),
      modelProvider:
        usedModel === provider.model
          ? provider.name
          : `${provider.kind}:${usedModel}`,
      modelName: usedModel,
      promptVersion: AI_PROMPT_VERSION,
    };
  } catch (error) {
    // Running out of this invocation's budget is not a provider failure: let
    // the caller release the item back to pending so the next batch resumes it
    // instead of storing an unwanted heuristic fallback.
    if (error instanceof AiError && error.deadlineExhausted) throw error;
    const fallbackEnabled =
      options.fallbackHeuristicOnRateLimit ?? isAiHeuristicFallbackEnabled();
    if (!goalContext && fallbackEnabled && error instanceof AiError) {
      recordMetric("ai_heuristic_fallbacks_total");
      recordMetric(`ai_heuristic_fallback_${error.code}_total`);
      return {
        analysis: finalizeHeuristicAnalysis(
          analyzeHeuristic(input),
          input.content,
          learningPreferences,
        ),
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        promptVersion: AI_PROMPT_VERSION,
      };
    }
    throw error;
  }
}

/**
 * Generates a draft reply. It is stored for review by default; the opt-in
 * scheduled automation can send it when auto-send is enabled.
 */
export async function generateReply(input: {
  content: string;
  authorIdentifier?: string | null;
  analysis: Pick<AiAnalysis, "classification" | "intent" | "suggestedReply"> & {
    requirements?: readonly string[];
    topics?: readonly string[];
  };
}, options: {
  forceHeuristic?: boolean;
  fallbackHeuristicOnRateLimit?: boolean;
  groqDeps?: GroqDeps;
  /** Optional real-world reply outcome guidance for future draft style. */
  qualityContext?: string | null;
} = {}): Promise<{
  content: string;
  modelProvider: string;
}> {
  const heuristicReply = () =>
    ensurePortfolioLink(
      generateHeuristicReply({
        category: input.analysis.classification,
        input: {
          content: input.content,
          authorIdentifier: input.authorIdentifier,
        },
      }),
      THREADS_REPLY_MAX_CHARS,
    );

  const provider = getAiProviderInfo();
  if (provider.kind === "heuristic" || options.forceHeuristic) {
    return {
      content: heuristicReply(),
      modelProvider: "demo-heuristic",
    };
  }

  const config = getAiProviderConfig();
  if (!config) {
    return {
      content: heuristicReply(),
      modelProvider: "demo-heuristic",
    };
  }
  let usedModel = config.model;
  try {
    const reply = await generateReplyWithGroq(
      {
        content: input.content,
        authorIdentifier: input.authorIdentifier,
        category: input.analysis.classification,
        intent: input.analysis.intent,
        requirements: input.analysis.requirements,
        topics: input.analysis.topics,
        qualityContext: options.qualityContext,
      },
      config.apiKeys,
      config.model,
      {
        ...providerRuntimeDeps(config),
        fallbackModels: config.fallbackModels,
        // Interactive reply drafting fails over quickly instead of sleeping
        // through long Retry-After windows from the provider.
        rateLimitMaxAttempts: 1,
        ...options.groqDeps,
        onModelUsed: (model) => {
          usedModel = model;
          options.groqDeps?.onModelUsed?.(model);
        },
      },
    );
    if (!replyMatchesPostLanguage(input.content, reply)) {
      // Deterministic guarantee: never return a draft in the wrong language,
      // even if the provider ignored the language instruction twice.
      return {
        content: heuristicReply(),
        modelProvider: "demo-heuristic",
      };
    }
    return {
      content: ensurePortfolioLink(reply, THREADS_REPLY_MAX_CHARS),
      modelProvider:
        usedModel === provider.model
          ? provider.name
          : `${provider.kind}:${usedModel}`,
    };
  } catch (error) {
    if (error instanceof AiError && error.deadlineExhausted) throw error;
    const fallbackEnabled =
      options.fallbackHeuristicOnRateLimit ?? isAiHeuristicFallbackEnabled();
    if (fallbackEnabled && error instanceof AiError) {
      recordMetric("ai_heuristic_fallbacks_total");
      recordMetric(`ai_heuristic_fallback_${error.code}_total`);
      return {
        content: heuristicReply(),
        modelProvider: "demo-heuristic",
      };
    }
    throw error;
  }
}
