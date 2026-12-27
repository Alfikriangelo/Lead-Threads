"use server";

import { headers } from "next/headers";
import { ApiError } from "@/lib/api";
import { enforceRateLimit } from "@/lib/rate-limit";
import { sendDemoRequestNotification } from "@/lib/services/demo-requests";
import { demoRequestSchema, firstIssue } from "@/lib/validation";

export type DemoRequestFormState = {
  error?: string;
  notice?: string;
};

function formText(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

async function enforceDemoRequestRateLimit(): Promise<void> {
  try {
    const requestHeaders = await headers();
    const forwarded = requestHeaders.get("x-forwarded-for") ?? "";
    const ip =
      forwarded.split(",")[0]?.trim() ||
      requestHeaders.get("x-real-ip")?.trim() ||
      "unknown";
    enforceRateLimit(`demo-request:${ip}`, "demo-request", {
      limit: 5,
      windowMs: 10 * 60_000,
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Header access can be unavailable in non-request contexts; keep going.
  }
}

export async function requestDemoAction(
  _prevState: DemoRequestFormState,
  formData: FormData,
): Promise<DemoRequestFormState> {
  // Honeypot field for bots. Pretend success without sending mail.
  if (formText(formData, "website").trim().length > 0) {
    return {
      notice:
        "Thanks! Your demo request has been sent. I'll get back to you by email soon.",
    };
  }

  const parsed = demoRequestSchema.safeParse({
    fullName: formText(formData, "fullName"),
    email: formText(formData, "email"),
    company: formText(formData, "company") || undefined,
    message: formText(formData, "message") || undefined,
  });
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  try {
    await enforceDemoRequestRateLimit();
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    return {
      error: "Could not send your demo request right now. Please try again.",
    };
  }

  const result = await sendDemoRequestNotification(parsed.data);
  if (!result.ok) return { error: result.error };

  const firstName = parsed.data.fullName.split(/\s+/)[0] || parsed.data.fullName;
  return {
    notice: `Thanks, ${firstName}! Your demo request has been sent. I'll reply to ${parsed.data.email} soon.`,
  };
}
