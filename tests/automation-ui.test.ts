import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { before, describe, it } from "node:test";

type SourceName =
  | "leadPanel"
  | "outcomeFeedback"
  | "replyPanel"
  | "jobRetry"
  | "autoRefresh"
  | "leadPage"
  | "automationPage"
  | "healthRoute"
  | "autoReplyRoute"
  | "outcomeRoute"
  | "jobRetryRoute";

const FILE_BY_SOURCE: Record<SourceName, string> = {
  leadPanel: "components/app/LeadAutoReplyPanel.tsx",
  outcomeFeedback: "components/app/ReplyOutcomeFeedback.tsx",
  replyPanel: "components/app/ReplyPanel.tsx",
  jobRetry: "components/app/AutomationJobRetryButton.tsx",
  autoRefresh: "components/app/AutomationAutoRefresh.tsx",
  leadPage: "app/(product)/(workspace)/leads/[id]/page.tsx",
  automationPage: "app/(product)/(workspace)/automation/page.tsx",
  healthRoute: "app/api/health/route.ts",
  autoReplyRoute: "app/api/leads/[id]/auto-reply/route.ts",
  outcomeRoute: "app/api/replies/[id]/outcome/route.ts",
  jobRetryRoute: "app/api/automation/jobs/[id]/retry/route.ts",
};

let sources: Record<SourceName, string>;

before(async () => {
  const entries = Object.entries(FILE_BY_SOURCE) as Array<
    [SourceName, string]
  >;
  const loaded = await Promise.all(
    entries.map(async ([name, relativePath]) => {
      const content = await fs.readFile(
        path.resolve(process.cwd(), relativePath),
        "utf8",
      );
      return [name, content] as const;
    }),
  );
  sources = Object.fromEntries(loaded) as Record<SourceName, string>;
});

describe("lead auto-reply readiness UI contract", () => {
  it("renders every eligibility check and lets eligible users retry after confirmation", () => {
    const src = sources.leadPanel;
    assert.match(src, /^"use client";/m);
    assert.match(src, /import \{ apiRequest \} from "@\/lib\/client"/);
    assert.match(
      src,
      /import type \{ LeadAutoReplyEligibility \} from "@\/lib\/services\/auto-reply-eligibility"/,
    );
    assert.match(src, /initialEligibility: LeadAutoReplyEligibility/);
    assert.match(src, /useState\(initialEligibility\)/);
    assert.match(src, /eligibility\.checks\.map\(\(check\) =>/);
    assert.match(src, /\{check\.label\}/);
    assert.match(src, /\{check\.detail\}/);
    assert.match(src, /const passedCount = eligibility\.checks\.filter/);
    assert.match(src, /Retry auto-reply/);
    assert.match(src, /Auto-reply readiness/);
    assert.match(src, /window\.confirm\(/);
    assert.match(src, /publishes a reply to the Threads post/i);
    assert.match(src, /`\/api\/leads\/\$\{leadId\}\/auto-reply`/);
    assert.match(
      src,
      /apiRequest<[\s\S]*?>\(`\/api\/leads\/\$\{leadId\}\/auto-reply`, \{\s*method: "POST",?\s*\}\)/,
    );
    assert.match(src, /if \(pending \|\| !eligibility\.eligible\) return;/);
    assert.match(src, /disabled=\{pending \|\| !eligibility\.eligible\}/);
    assert.match(src, /setEligibility\(result\.data\.eligibility\)/);
    assert.match(src, /setSentReply\(result\.data\.reply\)/);
    assert.match(src, /Auto-reply sent \{formatDateTime/);
    assert.match(src, /role="status"/);
    assert.match(src, /role="alert"/);
    assert.match(src, /atomic lock prevents duplicate/);
    assert.match(src, /Last checked \{formatDateTime\(eligibility\.checkedAt\)\}/);
  });

  it("wires readiness and outcomes into the lead detail page", () => {
    const src = sources.leadPage;
    assert.match(
      src,
      /import LeadAutoReplyPanel from "@\/components\/app\/LeadAutoReplyPanel"/,
    );
    assert.match(
      src,
      /import \{ getLeadAutoReplyEligibility \} from "@\/lib\/services\/auto-reply-eligibility"/,
    );
    assert.match(
      src,
      /const \[replySendReadiness, autoReplyEligibility, replyOutcomes\] =\s*await Promise\.all\(\[\s*getReplySendReadinessForUser\(user\.id, post\),\s*getLeadAutoReplyEligibility\(user\.id, lead\.id\),\s*store\.listReplyOutcomes\(user\.id, \{ limit: 200 \}\)\.catch\(\(\) => \[\]\),\s*\]\)/,
    );
    assert.match(
      src,
      /outcomesByReplyId = new Map\(\s*replyOutcomes\.map\(\(outcome\) => \[outcome\.replyId, outcome\]\),\s*\)/,
    );
    assert.match(
      src,
      /initialReplyOutcomes = Object\.fromEntries\([\s\S]*?outcomesByReplyId\.get\(reply\.id\)[\s\S]*?\.filter\(\(outcome\) => outcome !== undefined\)[\s\S]*?\[outcome\.replyId, outcome\]/,
    );
    assert.match(
      src,
      /<LeadAutoReplyPanel\s+leadId=\{lead\.id\}\s+initialEligibility=\{autoReplyEligibility\}\s+\/>/,
    );
    assert.match(
      src,
      /<ReplyPanel\s+leadId=\{lead\.id\}\s+initialReplies=\{lead\.replies\}\s+sendReadiness=\{replySendReadiness\}\s+initialOutcomes=\{initialReplyOutcomes\}\s+\/>/,
    );
  });
});

describe("reply outcome feedback UI contract", () => {
  it("renders good/bad feedback controls for sent replies only", () => {
    const src = sources.outcomeFeedback;
    assert.match(src, /^"use client";/m);
    assert.match(src, /from "@\/lib\/client"/);
    assert.match(src, /REPLY_REJECTION_REASONS/);
    assert.match(src, /REPLY_REJECTION_REASON_LABELS/);
    assert.match(src, /replyId: string/);
    assert.match(src, /initialOutcome: ReplyOutcomeRecord \| null/);
    assert.match(src, /`\/api\/replies\/\$\{replyId\}\/outcome`/);
    assert.match(
      src,
      /apiRequest<\{ outcome: ReplyOutcomeRecord \}>\(\s*`\/api\/replies\/\$\{replyId\}\/outcome`,\s*\{\s*method: "POST",/,
    );
    assert.match(src, /How did this sent reply perform\?/);
    assert.match(src, /Good reply/);
    assert.match(src, /Needs improvement/);
    assert.match(src, /Marked good/);
    assert.match(src, /Marked needs improvement/);
    assert.match(src, /Not rated yet/);
    assert.match(src, /REPLY_REJECTION_REASONS\.map\(\(value\) =>/);
    assert.match(src, /\{REPLY_REJECTION_REASON_LABELS\[value\]\}/);
    assert.match(src, /maxLength=\{300\}/);
    assert.match(src, /Save rejection feedback/);
    assert.match(
      src,
      /evaluation: "bad",\s*rejectionReason: reason \|\| null,\s*rejectionNotes: notes\.trim\(\) \|\| null,/,
    );
    assert.match(
      src,
      /save\(\{ evaluation: "good", rejectionReason: null, rejectionNotes: null \}\)/,
    );
    assert.match(src, /setOutcome\(result\.data\.outcome\)/);
    assert.match(src, /role="status"/);
    assert.match(src, /role="alert"/);
    assert.match(src, /savedMessage/);
    assert.match(src, /setError\(result\.error\.message\)/);
  });

  it("passes per-reply outcomes from ReplyPanel only inside the sent block", () => {
    const src = sources.replyPanel;
    assert.match(src, /import ReplyOutcomeFeedback from "\.\/ReplyOutcomeFeedback"/);
    assert.match(src, /initialOutcomes = \{\}/);
    assert.match(src, /initialOutcomes\?: Record<string, ReplyOutcomeRecord>/);
    assert.match(src, /const sent = Boolean\(reply\.sentAt\)/);
    assert.match(src, /initialOutcome=\{initialOutcomes\[reply\.id\] \?\? null\}/);
    const sentBlock = src.indexOf("reply.sentAt ? (\n        <>");
    const feedback = src.indexOf("<ReplyOutcomeFeedback");
    assert.ok(sentBlock >= 0, "Expected sent-reply block");
    assert.ok(feedback > sentBlock, "Feedback must render inside sent block");
    assert.match(
      src.slice(feedback, feedback + 220),
      /<ReplyOutcomeFeedback\s+replyId=\{reply\.id\}\s+initialOutcome=\{initialOutcome\}\s+\/>/,
    );
  });
});

describe("automation monitoring UI contract", () => {
  it("auto-refreshes server data and explains which sent replies are tracked", () => {
    const refreshSrc = sources.autoRefresh;
    assert.match(refreshSrc, /^"use client";/m);
    assert.match(refreshSrc, /import \{ useRouter \} from "next\/navigation"/);
    assert.match(refreshSrc, /useTransition/);
    assert.match(refreshSrc, /router\.refresh\(\)/);
    assert.match(refreshSrc, /document\.visibilityState === "hidden"/);
    assert.match(refreshSrc, /document\.addEventListener\("visibilitychange"/);
    assert.match(refreshSrc, /window\.addEventListener\("focus"/);
    assert.match(refreshSrc, /window\.setInterval\(refresh, intervalMs\)/);
    assert.match(refreshSrc, /Auto-updates every/);
    assert.match(refreshSrc, /Refreshing\.\.\./);

    const src = sources.automationPage;
    assert.match(
      src,
      /import AutomationAutoRefresh from "@\/components\/app\/AutomationAutoRefresh"/,
    );
    assert.match(src, /<AutomationAutoRefresh \/>/);
    assert.match(
      src,
      /Only replies sent by Scheduled automation or Manual Run now are listed\s+here\. Replies posted directly in the Threads app are not recorded in\s+this workspace\./,
    );
  });

  it("renders persisted alerts, health, jobs, events, and reply quality", () => {
    const src = sources.automationPage;
    assert.match(
      src,
      /import AutomationJobRetryButton from "@\/components\/app\/AutomationJobRetryButton"/,
    );
    assert.match(
      src,
      /import \{ getWorkspaceHealthForUser \} from "@\/lib\/services\/health"/,
    );
    assert.match(
      src,
      /import \{ computeReplyQualityMetrics \} from "@\/lib\/services\/reply-quality"/,
    );
    assert.match(
      src,
      /import \{\s*presentAutomationRun,\s*summarizeAnalysisProgress,\s*type AnalysisProgressSnapshot,\s*type AutomationRunView,\s*\} from "@\/lib\/services\/automation-run-status"/,
    );
    assert.match(
      src,
      /import \{\s*isRetryableAutomationJob,\s*prioritizeAutomationJobsForDisplay,\s*\} from "@\/lib\/automation-jobs"/,
    );
    assert.match(src, /getWorkspaceHealthForUser\(user\.id, \{ store \}\)\.catch\(\(\) => null\)/);
    assert.match(src, /\.listSearchHistory\(user\.id, 100, 0\)/);
    assert.match(src, /store\.getSearchHistory\(user\.id, id\)/);
    assert.match(src, /const latestRunView = latestRun \? runView\(latestRun\) : null/);
    assert.match(src, /presentAutomationRun\(run, history, progress\)/);
    assert.match(
      src,
      /\.listAutomationEvents\(user\.id, \{\s*limit: EVENTS_PER_PAGE,\s*offset: eventOffset,\s*\.\.\.eventFilterOptions,\s*\}\)/,
    );
    assert.match(src, /\.countAutomationEvents\(user\.id, eventFilterOptions\)/);
    assert.match(
      src,
      /\.listAutomationAlerts\(user\.id, \{\s*limit: ALERTS_PER_PAGE,\s*offset: alertOffset,\s*\}\)/,
    );
    assert.match(src, /store\.countAutomationAlerts/);
    assert.match(
      src,
      /\.listAutomationJobs\(user\.id, \{\s*limit: JOBS_PER_PAGE,\s*offset: jobOffset,\s*\}\)/,
    );
    assert.match(src, /\.countAutomationJobs\(user\.id\)/);
    assert.match(
      src,
      /const automationJobsForDisplay = prioritizeAutomationJobsForDisplay\(\s*automationJobs,\s*\{ nowMs: now\.getTime\(\), limit: JOBS_PER_PAGE \},\s*\)/,
    );
    assert.match(src, /\.listReplyOutcomes\(user\.id, \{ limit: 200 \}\)/);
    assert.match(src, /\.countAutomationJobs\(user\.id, "pending"\)/);
    assert.match(src, /\.countAutomationJobs\(user\.id, "running"\)/);
    assert.match(src, /\.countAutomationJobs\(user\.id, "dead_letter"\)/);
    assert.match(src, /const replyQuality = computeReplyQualityMetrics\(replyOutcomes\)/);

    for (const id of [
      "automation-alerts-title",
      "automation-health-title",
      "automation-jobs-title",
      "automation-events-title",
      "automation-quality-title",
    ]) {
      assert.match(src, new RegExp(`aria-labelledby="${id}"`));
      assert.match(src, new RegExp(`id="${id}"`));
    }

    // Active alerts
    assert.match(src, /Active automation alerts/);
    assert.match(src, /activeAlerts\.map\(\(alert\) =>/);
    assert.match(src, /\{alert\.title\}/);
    assert.match(src, /\{alert\.message\}/);
    assert.match(src, /alert\.severity === "error" \? "Error" : "Warning"/);

    // Workspace health and per-key Groq status
    assert.match(src, /Workspace health/);
    assert.match(src, /workspaceHealth\.checks\.map\(\(check\) =>/);
    assert.match(src, /\{check\.label\}/);
    assert.match(src, /\{check\.detail\}/);
    assert.match(src, /workspaceHealth\.groq\.configuredKeys > 0/);
    assert.match(src, /workspaceHealth\.groq\.keys\.map\(\(key\) =>/);
    assert.match(src, /\{key\.label\}/);
    assert.match(src, /key\.state === "healthy"/);
    assert.match(src, /key\.state === "cooldown"/);
    assert.match(src, /formatCooldown\(key\.cooldownRemainingMs\)/);
    assert.match(src, /Auth failed/);
    assert.match(src, /function formatCooldown/);
    assert.doesNotMatch(src, /href="\/api\/health"/);
    assert.doesNotMatch(src, /Health JSON/);
    assert.doesNotMatch(src, /healthy \?/);
    assert.doesNotMatch(src, /pending \?/);
    assert.doesNotMatch(src, /Available \{[^}]+\} \? Updated/);
    assert.match(src, /RunMetrics run=\{latestRun\} view=\{latestRunView\}/);
    assert.match(src, /<RunMetrics run=\{run\} view=\{view\} \/>/);
    assert.match(src, /view\.analysisProgressText/);
    assert.match(src, /view\.analysisEtaText/);

    // Next run aligns with the pg_cron every-20-minutes schedule (:00, :20, :40 UTC/WIB).
    assert.match(src, /AUTOMATION_SCHEDULE_UTC_MINUTES/);
    assert.match(src, /Every 20 minutes at :00, :20, :40 WIB/);
    assert.match(src, /const upcomingRun = nextScheduledRun\(now\)/);

    // Durable jobs with retry for dead-lettered or stuck analysis/discovery work
    assert.match(src, /Durable job queue/);
    assert.match(src, /automationJobsForDisplay\.map\(\(job\) =>/);
    assert.match(src, /\{JOB_TYPE_LABELS\[job\.type\]\}/);
    assert.match(src, /\{JOB_STATUS_LABELS\[job\.status\]\}/);
    assert.match(src, /Attempt \{job\.attempts\}\/\{job\.maxAttempts\}/);
    assert.match(src, /\{job\.lastError\}/);
    assert.match(
      src,
      /isRetryableAutomationJob\(job\) \? \(\s*<AutomationJobRetryButton jobId=\{job\.id\} \/>\s*\) : null/,
    );

    // Activity log with level/kind filters
    assert.match(src, /Automation activity log/);
    assert.match(src, /automationEvents\.map\(\(event\) =>/);
    assert.doesNotMatch(src, /automationEvents\.slice\(/);
    assert.match(src, /\{event\.kind\}/);
    assert.match(src, /\{event\.message\}/);
    assert.match(src, /\{event\.level\}/);
    assert.match(src, /eventLevel/);
    assert.match(src, /eventKind/);
    assert.match(src, /EVENT_KIND_FILTERS\.map\(\(option\) =>/);
    assert.match(src, /filteredEventTotal/);
    assert.match(src, /aria-label="Automation activity log pagination"/);
    assert.match(src, /aria-label="Automation alerts pagination"/);
    assert.match(src, /aria-label="Durable job queue pagination"/);
    assert.match(src, /aria-label="Automation run history"/);
    assert.match(
      src,
      /listAutomationEvents\(user\.id, \{\s*limit: EVENTS_PER_PAGE,\s*offset: eventOffset,\s*\.\.\.eventFilterOptions,\s*\}\)/,
    );

    // Reply quality summary
    assert.match(src, /Reply quality feedback/);
    assert.match(src, /\{replyQuality\.evaluated\} evaluated/);
    assert.match(src, /\{replyQuality\.total\}/);
    assert.match(src, /\{replyQuality\.good\}/);
    assert.match(src, /\{replyQuality\.bad\}/);
    assert.match(src, /replyQuality\.goodRate === null/);
    assert.match(src, /Math\.round\(replyQuality\.goodRate \* 100\)/);
    assert.match(src, /Most common rejection reasons/);
    assert.match(src, /replyQuality\.topRejectionReasons\.map\(\(item\) =>/);
    assert.match(src, /\{item\.label\}/);
    assert.match(src, /\{item\.count\}/);
  });

  it("retries dead-lettered or stuck jobs through the authenticated retry endpoint", () => {
    const src = sources.jobRetry;
    assert.match(src, /^"use client";/m);
    assert.match(src, /import \{ useRouter \} from "next\/navigation"/);
    assert.match(src, /import \{ apiRequest \} from "@\/lib\/client"/);
    assert.match(src, /function AutomationJobRetryButton\(\{ jobId \}: \{ jobId: string \}\)/);
    assert.match(src, /`\/api\/automation\/jobs\/\$\{jobId\}\/retry`/);
    assert.match(
      src,
      /apiRequest<\{ job: \{ id: string \} \}>\(\s*`\/api\/automation\/jobs\/\$\{jobId\}\/retry`,\s*\{\s*method: "POST",?\s*\},?\s*\)/,
    );
    assert.match(src, /router\.refresh\(\)/);
    assert.match(src, /disabled=\{pending\}/);
    assert.match(src, /role="alert"/);
    assert.match(src, /Retry job/);
    assert.match(src, /Queueing\.\.\./);
    assert.match(src, /setError\(result\.error\.message\)/);
  });
});

describe("automation API route contracts", () => {
  it("exposes an owner-only health GET without echoing configuration", () => {
    const src = sources.healthRoute;
    assert.match(src, /export async function GET\(\)/);
    assert.match(src, /import \{ isThreadsHomeFeedOwner \} from "@\/lib\/owner"/);
    assert.match(src, /const user = await getSessionUser\(\)/);
    assert.match(src, /if \(!user\) return unauthorizedResponse\(\)/);
    assert.match(src, /if \(!isThreadsHomeFeedOwner\(user\)\)/);
    assert.match(src, /"FORBIDDEN"/);
    assert.match(src, /Workspace health is restricted to the workspace owner\./);
    assert.match(src, /const health = await getWorkspaceHealthForUser\(user\.id\)/);
    assert.match(src, /return jsonSuccess\(\{ health \}\)/);
    assert.match(src, /return handleRouteError\(error\)/);
    assert.doesNotMatch(src, /process\.env/);
    assert.doesNotMatch(src, /GROQ_API_KEY|GROQ_API_KEYS|TOKEN_ENCRYPTION_KEY|THREADS_APP_SECRET/);
  });

  it("retries a lead auto-reply through the shared eligibility service with rate limiting", () => {
    const src = sources.autoReplyRoute;
    assert.match(src, /export async function POST\(_request: Request, context: RouteContext\)/);
    assert.match(src, /const user = await getSessionUser\(\)/);
    assert.match(src, /if \(!user\) return unauthorizedResponse\(\)/);
    assert.match(src, /const \{ id \} = await context\.params/);
    assert.match(
      src,
      /enforceRateLimit\(user\.id, "auto-reply-retry", \{\s*limit: 10,\s*windowMs: 60_000,?\s*\}\)/,
    );
    assert.match(src, /const result = await retryAutomatedReplyForLead\(user\.id, id\)/);
    assert.match(src, /return jsonSuccess\(result\)/);
    assert.match(src, /return handleRouteError\(error\)/);
    assert.doesNotMatch(src, /store\.upsertReplyOutcome|markReplySent/);
  });

  it("validates reply outcome feedback and rejects unsent replies with a conflict", () => {
    const src = sources.outcomeRoute;
    assert.match(src, /export async function POST\(request: Request, context: RouteContext\)/);
    assert.match(src, /const user = await getSessionUser\(\)/);
    assert.match(src, /if \(!user\) return unauthorizedResponse\(\)/);
    assert.match(src, /const \{ id \} = await context\.params/);
    assert.match(
      src,
      /enforceRateLimit\(user\.id, "reply-outcome", \{\s*limit: 60,\s*windowMs: 60_000,?\s*\}\)/,
    );
    assert.match(src, /replyOutcomeSchema\.safeParse\(await readJsonBody\(request\)\)/);
    assert.match(src, /"VALIDATION_ERROR", firstIssue\(parsed\.error\), 400/);
    assert.match(src, /const reply = await store\.getReply\(user\.id, id\)/);
    assert.match(src, /"NOT_FOUND", "Reply draft not found\.", 404/);
    assert.match(src, /if \(!reply\.sentAt\)/);
    assert.match(
      src,
      /"REPLY_NOT_SENT",\s*"Quality feedback can be recorded after the reply is sent\.",\s*409,/,
    );
    assert.match(src, /const existing = await store\.getReplyOutcome\(user\.id, id\)/);
    assert.match(src, /store\.upsertReplyOutcome\(\{/);
    assert.match(src, /leadId: reply\.leadId/);
    assert.match(src, /sentAt: reply\.sentAt/);
    assert.match(
      src,
      /rejectionReason:\s*evaluation === "bad"\s*\?\s*parsed\.data\.rejectionReason !== undefined\s*\?\s*parsed\.data\.rejectionReason\s*:\s*existing\?\.rejectionReason \?\? null\s*:\s*null/,
    );
    assert.match(
      src,
      /rejectionNotes:\s*evaluation === "bad"\s*\?\s*parsed\.data\.rejectionNotes !== undefined\s*\?\s*parsed\.data\.rejectionNotes\s*:\s*existing\?\.rejectionNotes \?\? null\s*:\s*null/,
    );
    assert.match(src, /modelProvider: reply\.modelProvider/);
    assert.match(src, /promptVersion: existing\?\.promptVersion \?\? null/);
    assert.match(src, /return jsonSuccess\(\{ outcome \}\)/);
    assert.match(src, /return handleRouteError\(error\)/);
  });

  it("re-queues dead-lettered or stuck analysis/discovery jobs and rejects other jobs", () => {
    const src = sources.jobRetryRoute;
    assert.match(src, /import \{ isRetryableAutomationJob \} from "@\/lib\/automation-jobs"/);
    assert.match(src, /export async function POST\(_request: Request, context: RouteContext\)/);
    assert.match(src, /const user = await getSessionUser\(\)/);
    assert.match(src, /if \(!user\) return unauthorizedResponse\(\)/);
    assert.match(
      src,
      /enforceRateLimit\(user\.id, "automation-job-retry", \{\s*limit: 20,\s*windowMs: 60_000,?\s*\}\)/,
    );
    assert.match(src, /const \{ id \} = await context\.params/);
    assert.match(src, /const jobs = await store\.listAutomationJobs\(user\.id, \{ limit: 200 \}\)/);
    assert.match(src, /const job = jobs\.find\(\(item\) => item\.id === id\)/);
    assert.match(src, /"NOT_FOUND", "Automation job not found\.", 404/);
    assert.match(
      src,
      /if \(!isRetryableAutomationJob\(job\)\) \{\s*return jsonError\(\s*"JOB_NOT_RETRYABLE",\s*"Only dead-lettered or stuck analysis\/discovery jobs can be retried\.",\s*409,\s*\);\s*\}/,
    );
    assert.match(src, /const retried = await store\.retryAutomationJob\(user\.id, id\)/);
    assert.match(src, /if \(!retried\) \{\s*return jsonError\("NOT_FOUND", "Automation job not found\.", 404\);\s*\}/);
    assert.match(src, /return jsonSuccess\(\{ job: retried \}\)/);
    assert.match(src, /return handleRouteError\(error\)/);
  });
});
