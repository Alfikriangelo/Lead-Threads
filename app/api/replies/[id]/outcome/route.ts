import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { firstIssue, replyOutcomeSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

/** Records human quality feedback for a reply that was actually sent. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "reply-outcome", { limit: 60, windowMs: 60_000 });
    const parsed = replyOutcomeSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const store = await getStore();
    const reply = await store.getReply(user.id, id);
    if (!reply) {
      return jsonError("NOT_FOUND", "Reply draft not found.", 404);
    }
    if (!reply.sentAt) {
      return jsonError(
        "REPLY_NOT_SENT",
        "Quality feedback can be recorded after the reply is sent.",
        409,
      );
    }

    const existing = await store.getReplyOutcome(user.id, id);
    const evaluation = parsed.data.evaluation;
    const outcome = await store.upsertReplyOutcome({
      userId: user.id,
      replyId: id,
      leadId: reply.leadId,
      sentAt: reply.sentAt,
      evaluation,
      rejectionReason:
        evaluation === "bad"
          ? parsed.data.rejectionReason !== undefined
            ? parsed.data.rejectionReason
            : existing?.rejectionReason ?? null
          : null,
      rejectionNotes:
        evaluation === "bad"
          ? parsed.data.rejectionNotes !== undefined
            ? parsed.data.rejectionNotes
            : existing?.rejectionNotes ?? null
          : null,
      modelProvider: reply.modelProvider,
      promptVersion: existing?.promptVersion ?? null,
    });
    return jsonSuccess({ outcome });
  } catch (error) {
    return handleRouteError(error);
  }
}
