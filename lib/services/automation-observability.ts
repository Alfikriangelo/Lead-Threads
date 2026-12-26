import "server-only";
import type {
  AutomationAlertSeverity,
  AutomationEventLevel,
  AutomationMetadata,
} from "@/lib/domain";
import { sanitizeAutomationMetadata, sanitizeAutomationText } from "@/lib/observability";
import type { DataStore } from "@/lib/store/types";

export type AutomationEventInput = {
  kind: string;
  level?: AutomationEventLevel;
  message: string;
  metadata?: AutomationMetadata;
};

export type AutomationAlertInput = {
  alertKey: string;
  severity?: AutomationAlertSeverity;
  title: string;
  message: string;
  metadata?: AutomationMetadata;
};

export function safeErrorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return sanitizeAutomationText(error.message, 240) || fallback;
  }
  return fallback;
}

/** Best-effort persistent event; never breaks the automation path. */
export async function recordAutomationEventSafe(
  store: DataStore,
  userId: string,
  input: AutomationEventInput,
): Promise<void> {
  try {
    await store.recordAutomationEvent({
      userId,
      kind: sanitizeAutomationText(input.kind, 80) || "automation",
      level: input.level ?? "info",
      message: sanitizeAutomationText(input.message, 240),
      metadata: sanitizeAutomationMetadata(input.metadata),
    });
  } catch {
    // Observability persistence must never break searches or auto-replies.
  }
}

/** Best-effort persistent deduplicated alert; never breaks automation. */
export async function raiseAutomationAlertSafe(
  store: DataStore,
  userId: string,
  input: AutomationAlertInput,
): Promise<void> {
  try {
    await store.recordAutomationAlert({
      userId,
      alertKey: input.alertKey,
      severity: input.severity ?? "warning",
      title: sanitizeAutomationText(input.title, 160),
      message: sanitizeAutomationText(input.message, 240),
      metadata: sanitizeAutomationMetadata(input.metadata),
    });
  } catch {
    // Observability persistence must never break searches or auto-replies.
  }
}

export async function resolveAutomationAlertSafe(
  store: DataStore,
  userId: string,
  alertKey: string,
): Promise<void> {
  try {
    await store.resolveAutomationAlert(userId, alertKey);
  } catch {
    // Best effort only.
  }
}
