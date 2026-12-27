import "server-only";
import { getDemoRequestEmailConfig } from "@/lib/env";
import { CONTACT_EMAIL, SITE_NAME, SITE_URL } from "@/lib/site";
import type { DemoRequestInput } from "@/lib/validation";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const FORMSUBMIT_ENDPOINT = "https://formsubmit.co/ajax";
const REQUEST_TIMEOUT_MS = 10_000;

export type DemoRequestDeliveryResult =
  | { ok: true; provider: "resend" | "formsubmit" }
  | { ok: false; error: string };

export type SendDemoRequestOptions = {
  fetchImpl?: typeof fetch;
  resendApiKey?: string | null;
  fromEmail?: string;
  toEmail?: string;
  /** FormSubmit alias token; hides the recipient email in the endpoint. */
  formsubmitToken?: string | null;
  /** Public origin sent as Origin/Referer to FormSubmit. Defaults to SITE_URL. */
  origin?: string;
  now?: Date;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildDemoRequestEmail(
  input: DemoRequestInput,
  now: Date = new Date(),
): { subject: string; text: string; html: string } {
  const company = input.company ?? "Not provided";
  const message = input.message ?? "Not provided";
  const submittedAt = now.toISOString();
  const subject = input.company
    ? `New demo request: ${input.fullName} (${input.company})`
    : `New demo request: ${input.fullName}`;

  const lines = [
    `New ${SITE_NAME} demo request`,
    "",
    `Name: ${input.fullName}`,
    `Email: ${input.email}`,
    `Company or workspace: ${company}`,
    `Submitted: ${submittedAt}`,
    "",
    "What they want to try:",
    message,
    "",
    "Reply directly to this email to answer the requester.",
  ];
  const text = lines.join("\n");

  const rows: Array<[string, string]> = [
    ["Name", input.fullName],
    ["Email", input.email],
    ["Company or workspace", company],
    ["Submitted", submittedAt],
  ];
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><th align="left" style="padding:6px 12px 6px 0;color:#5d6379;font:600 13px/1.4 Arial,sans-serif;">${escapeHtml(
          label,
        )}</th><td style="padding:6px 0;color:#0b0e22;font:400 13px/1.4 Arial,sans-serif;">${escapeHtml(
          value,
        )}</td></tr>`,
    )
    .join("");
  const html = [
    '<!doctype html><html><body style="margin:0;padding:24px;background:#f6f7fb;">',
    '<div style="max-width:560px;margin:0 auto;padding:24px;border:1px solid #e4e7f0;border-radius:16px;background:#ffffff;">',
    `<p style="margin:0 0 4px;color:#4a3bd0;font:600 11px/1.4 Arial,sans-serif;letter-spacing:0.12em;text-transform:uppercase;">${escapeHtml(
      SITE_NAME,
    )}</p>`,
    '<h1 style="margin:0 0 16px;color:#0b0e22;font:600 22px/1.3 Georgia,serif;">New demo request</h1>',
    `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rowsHtml}</table>`,
    '<p style="margin:20px 0 6px;color:#0b0e22;font:600 13px/1.4 Arial,sans-serif;">What they want to try</p>',
    `<p style="margin:0;padding:12px;border-radius:10px;background:#f6f7fb;color:#0b0e22;font:400 14px/1.6 Arial,sans-serif;white-space:pre-wrap;">${escapeHtml(
      message,
    )}</p>`,
    '<p style="margin:20px 0 0;color:#5d6379;font:400 12px/1.5 Arial,sans-serif;">Reply directly to this email to answer the requester.</p>',
    "</div></body></html>",
  ].join("");

  return { subject, text, html };
}

function deliveryFailure(): DemoRequestDeliveryResult {
  return {
    ok: false,
    error: `Could not send your demo request right now. Please try again or email ${CONTACT_EMAIL}.`,
  };
}

async function sendWithResend(
  input: DemoRequestInput,
  content: { subject: string; text: string; html: string },
  config: { apiKey: string; fromEmail: string; toEmail: string },
  fetchImpl: typeof fetch,
): Promise<DemoRequestDeliveryResult> {
  try {
    const response = await fetchImpl(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: config.fromEmail,
        to: [config.toEmail],
        reply_to: input.email,
        subject: content.subject,
        text: content.text,
        html: content.html,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(
        `[demo-request] Resend delivery failed with status ${response.status}.`,
      );
      return deliveryFailure();
    }
    return { ok: true, provider: "resend" };
  } catch (error) {
    console.error(
      "[demo-request] Resend delivery failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return deliveryFailure();
  }
}

async function sendWithFormSubmit(
  input: DemoRequestInput,
  content: { subject: string; text: string },
  toEmail: string,
  formsubmitToken: string | undefined,
  origin: string,
  fetchImpl: typeof fetch,
): Promise<DemoRequestDeliveryResult> {
  const normalizedOrigin = origin.replace(/\/+$/, "");
  const formUrl = `${normalizedOrigin}/request-demo`;
  const endpointId = formsubmitToken ?? toEmail;
  try {
    const response = await fetchImpl(
      `${FORMSUBMIT_ENDPOINT}/${encodeURIComponent(endpointId)}`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          // FormSubmit rejects server-side requests without a web origin.
          Origin: normalizedOrigin,
          Referer: formUrl,
        },
        body: JSON.stringify({
          name: input.fullName,
          email: input.email,
          _replyto: input.email,
          _subject: content.subject,
          _template: "table",
          _captcha: "false",
          _url: formUrl,
          message: content.text,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    let successFlag: unknown;
    let providerMessage = "";
    try {
      const parsed = (await response.json()) as Record<string, unknown> | null;
      successFlag = parsed?.success;
      if (typeof parsed?.message === "string") providerMessage = parsed.message;
    } catch {
      // Some deployments return an empty body; rely on the HTTP status.
    }
    if (
      !response.ok ||
      successFlag === false ||
      successFlag === "false"
    ) {
      const needsActivation = /activation/i.test(providerMessage);
      console.error(
        `[demo-request] FormSubmit delivery failed with status ${response.status}${
          needsActivation ? " (activation required)" : ""
        }.`,
      );
      if (needsActivation) {
        return {
          ok: false,
          error: `Demo request email delivery is not activated yet. Check ${toEmail} for the FormSubmit activation email, click the activation link, then try again.`,
        };
      }
      return deliveryFailure();
    }
    return { ok: true, provider: "formsubmit" };
  } catch (error) {
    console.error(
      "[demo-request] FormSubmit delivery failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return deliveryFailure();
  }
}

/**
 * Sends the owner an email for each public demo request. Uses Resend when
 * RESEND_API_KEY is configured, otherwise falls back to FormSubmit's keyless
 * AJAX endpoint so the form works without extra setup.
 */
export async function sendDemoRequestNotification(
  input: DemoRequestInput,
  options: SendDemoRequestOptions = {},
): Promise<DemoRequestDeliveryResult> {
  const config = getDemoRequestEmailConfig();
  const toEmail = options.toEmail ?? config.toEmail;
  const fromEmail = options.fromEmail ?? config.fromEmail;
  const resendApiKey =
    options.resendApiKey === undefined
      ? config.resendApiKey
      : (options.resendApiKey ?? undefined);
  const formsubmitToken =
    options.formsubmitToken === undefined
      ? config.formsubmitToken
      : (options.formsubmitToken ?? undefined);
  const fetchImpl = options.fetchImpl ?? fetch;
  const content = buildDemoRequestEmail(input, options.now);

  if (resendApiKey) {
    return sendWithResend(
      input,
      content,
      { apiKey: resendApiKey, fromEmail, toEmail },
      fetchImpl,
    );
  }
  const origin = options.origin ?? SITE_URL;
  return sendWithFormSubmit(
    input,
    content,
    toEmail,
    formsubmitToken,
    origin,
    fetchImpl,
  );
}
