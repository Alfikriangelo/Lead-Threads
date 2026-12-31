import "server-only";
import type { UserLearningProfile } from "@/lib/domain";
import {
  buildLearnedPreferences,
  computeFeedbackFingerprint,
} from "@/lib/learning";
import { getAdminStore, getStore } from "@/lib/store";
import type { DataStore } from "@/lib/store/types";

export type LearnUserReason =
  | "learned"
  | "no_feedback"
  | "no_new_feedback"
  | "error";

export type LearnUserPreferencesResult = {
  userId: string;
  learned: boolean;
  reason: LearnUserReason;
  profile: UserLearningProfile | null;
  feedbackCount: number;
  newFeedbackCount: number;
  errorMessage?: string;
};

export type ScheduledLearningSummary = {
  usersChecked: number;
  usersLearned: number;
  usersSkipped: number;
  usersFailed: number;
  results: LearnUserPreferencesResult[];
};

export type LearnUserPreferencesOptions = {
  store?: DataStore;
  now?: () => Date;
};

/**
 * Rebuilds one user's learned preference profile from all labelled feedback.
 * The feedback fingerprint gates work: when nothing changed since the stored
 * profile, no profile write happens.
 */
export async function learnUserPreferences(
  userId: string,
  options: LearnUserPreferencesOptions = {},
): Promise<LearnUserPreferencesResult> {
  const store = options.store ?? (await getStore());
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const records = await store.listFeedbackExamples(userId);
  const existing = await store.getUserLearningProfile(userId);

  if (records.length === 0) {
    return {
      userId,
      learned: false,
      reason: "no_feedback",
      profile: existing,
      feedbackCount: 0,
      newFeedbackCount: 0,
    };
  }

  const fingerprint = computeFeedbackFingerprint(records);
  const hasRelevanceCauses =
    existing?.preferences.relevantCount === 0 ||
    (existing?.preferences.relevanceCauses.length ?? 0) > 0;
  if (
    existing &&
    existing.feedbackFingerprint === fingerprint &&
    hasRelevanceCauses
  ) {
    return {
      userId,
      learned: false,
      reason: "no_new_feedback",
      profile: existing,
      feedbackCount: records.length,
      newFeedbackCount: 0,
    };
  }

  const preferences = buildLearnedPreferences(records);
  const saved = await store.saveUserLearningProfile({
    userId,
    feedbackFingerprint: fingerprint,
    feedbackCount: records.length,
    relevantCount: preferences.relevantCount,
    irrelevantCount: preferences.irrelevantCount,
    lastLearnedAt: nowIso,
    updatedAt: nowIso,
    preferences,
  });

  return {
    userId,
    learned: true,
    reason: "learned",
    profile: saved,
    feedbackCount: records.length,
    newFeedbackCount: Math.max(0, records.length - (existing?.feedbackCount ?? 0)),
  };
}

/**
 * Scheduled learning sweep (every 20 minutes): learns only for users that have
 * feedback and skips any user whose feedback fingerprint is unchanged since
 * the last run.
 */
export async function runScheduledLearning(
  options: {
    store?: DataStore;
    now?: () => Date;
    userIds?: string[];
  } = {},
): Promise<ScheduledLearningSummary> {
  const store = options.store ?? (await getAdminStore());
  const userIds = (
    options.userIds ?? (await store.listUserIdsWithFeedback())
  ).slice();
  const results: LearnUserPreferencesResult[] = [];

  for (const userId of userIds) {
    try {
      results.push(
        await learnUserPreferences(userId, { store, now: options.now }),
      );
    } catch (error) {
      results.push({
        userId,
        learned: false,
        reason: "error",
        profile: null,
        feedbackCount: 0,
        newFeedbackCount: 0,
        errorMessage:
          error instanceof Error && error.message
            ? error.message.replace(/\s+/g, " ").trim().slice(0, 200)
            : "Learning failed for this user.",
      });
    }
  }

  return {
    usersChecked: userIds.length,
    usersLearned: results.filter((item) => item.learned).length,
    usersSkipped: results.filter(
      (item) => item.reason === "no_new_feedback" || item.reason === "no_feedback",
    ).length,
    usersFailed: results.filter((item) => item.reason === "error").length,
    results,
  };
}
