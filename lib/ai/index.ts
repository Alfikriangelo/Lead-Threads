import "server-only";
import { getGroqConfig, isAiHeuristicFallbackEnabled } from "@/lib/env";
import { recordMetric } from "@/lib/observability";
import { THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { AiError } from "./errors";
import { analyzeWithGroq, generateReplyWithGroq, type GroqDeps } from "./groq";
import {
  analyzeHeuristic,
  generateHeuristicReply,
  type AnalyzeInput,
} from "./heuristic";
import { ensurePortfolioLink } from "./reply-text";
import {
  AI_PROMPT_VERSION,
  normalizeAiAnalysis,
  type AiAnalysis,
  type RawAiAnalysis,
} from "./schema";

export type { AiAnalysis, AnalyzeInput };
export { AiError, AI_PROMPT_VERSION };
export { planSearch } from "./planner";

export type AiProviderInfo = {
  kind: "groq" | "heuristic";
  /** Stored on analysis rows for provenance. */
  name: string;
  model: string;
  promptVersion: string;
};

export function getAiProviderInfo(): AiProviderInfo {
  const { apiKey, model } = getGroqConfig();
  if (apiKey) {
    return {
      kind: "groq",
      name: `groq:${model}`,
      model,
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

/**
 * Analyzes a post with Groq when GROQ_API_KEY is configured, otherwise with
 * the deterministic local heuristic. Demo seeding can force the heuristic.
 */
export async function analyzePost(
  input: AnalyzeInput,
  options: {
    forceHeuristic?: boolean;
    fallbackHeuristicOnRateLimit?: boolean;
    groqDeps?: GroqDeps;
  } = {},
): Promise<AnalyzePostResult> {
  const provider = getAiProviderInfo();
  if (provider.kind === "heuristic" || options.forceHeuristic) {
    return {
      analysis: analyzeHeuristic(input),
      modelProvider: "demo-heuristic",
      modelName: "heuristic",
      promptVersion: AI_PROMPT_VERSION,
    };
  }

  try {
    const raw: RawAiAnalysis = await analyzeWithGroq(
      input,
      getGroqConfig().apiKey!,
      provider.model,
      options.groqDeps,
    );
    return {
      analysis: normalizeAiAnalysis(raw),
      modelProvider: provider.name,
      modelName: provider.model,
      promptVersion: AI_PROMPT_VERSION,
    };
  } catch (error) {
    const fallbackEnabled =
      options.fallbackHeuristicOnRateLimit ?? isAiHeuristicFallbackEnabled();
    if (
      fallbackEnabled &&
      error instanceof AiError &&
      error.code === "rate_limit"
    ) {
      recordMetric("ai_heuristic_fallbacks_total");
      return {
        analysis: analyzeHeuristic(input),
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        promptVersion: AI_PROMPT_VERSION,
      };
    }
    throw error;
  }
}

/**
 * Generates a draft reply. It is stored for review only: nothing is ever
 * posted to Threads automatically.
 */
export async function generateReply(input: {
  content: string;
  authorIdentifier?: string | null;
  analysis: Pick<AiAnalysis, "classification" | "intent" | "suggestedReply">;
}, options: {
  forceHeuristic?: boolean;
  fallbackHeuristicOnRateLimit?: boolean;
  groqDeps?: GroqDeps;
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

  try {
    const reply = await generateReplyWithGroq(
      {
        content: input.content,
        authorIdentifier: input.authorIdentifier,
        category: input.analysis.classification,
        intent: input.analysis.intent,
      },
      getGroqConfig().apiKey!,
      provider.model,
      {
        // Interactive reply drafting fails over quickly instead of sleeping
        // through long Retry-After windows from the provider.
        rateLimitMaxAttempts: 1,
        ...options.groqDeps,
      },
    );
    return {
      content: ensurePortfolioLink(reply, THREADS_REPLY_MAX_CHARS),
      modelProvider: provider.name,
    };
  } catch (error) {
    const fallbackEnabled =
      options.fallbackHeuristicOnRateLimit ?? isAiHeuristicFallbackEnabled();
    if (
      fallbackEnabled &&
      error instanceof AiError &&
      error.code === "rate_limit"
    ) {
      recordMetric("ai_heuristic_fallbacks_total");
      return {
        content: heuristicReply(),
        modelProvider: "demo-heuristic",
      };
    }
    throw error;
  }
}
