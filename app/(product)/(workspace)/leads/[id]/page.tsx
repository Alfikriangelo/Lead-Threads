import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import AnalysisFeedback from "@/components/app/AnalysisFeedback";
import {
  CategoryBadge,
  PriorityBadge,
  ProviderBadge,
  ResultOriginBadge,
  StatusBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import LeadAutoReplyPanel from "@/components/app/LeadAutoReplyPanel";
import LeadControls from "@/components/app/LeadControls";
import LeadNotesPanel from "@/components/app/LeadNotesPanel";
import ReanalyzeButton from "@/components/app/ReanalyzeButton";
import ReplyPanel from "@/components/app/ReplyPanel";
import ScoreBars from "@/components/app/ScoreBars";
import { IconArrowLeft, IconExternal } from "@/components/app/icons";
import {
  buttonSecondary,
  cardClass,
  cardPad,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { getLeadAutoReplyEligibility } from "@/lib/services/auto-reply-eligibility";
import { getReplySendReadinessForUser } from "@/lib/services/leads";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Lead detail",
  description: "Review a saved lead, its AI analysis, notes, and reply drafts.",
};

type LeadDetailPageProps = {
  params: Promise<{ id: string }>;
};

export default async function LeadDetailPage({ params }: LeadDetailPageProps) {
  const { id } = await params;
  const user = await requireUser();
  const store = await getStore();
  const lead = await store.getLeadDetail(user.id, id);
  if (!lead) notFound();

  const { post, analysis } = lead;
  const requirements = Array.isArray(analysis.requirements)
    ? analysis.requirements
    : [];
  const [replySendReadiness, autoReplyEligibility, replyOutcomes] =
    await Promise.all([
      getReplySendReadinessForUser(user.id, post),
      getLeadAutoReplyEligibility(user.id, lead.id),
      store.listReplyOutcomes(user.id, { limit: 200 }).catch(() => []),
    ]);
  const outcomesByReplyId = new Map(
    replyOutcomes.map((outcome) => [outcome.replyId, outcome]),
  );
  const initialReplyOutcomes = Object.fromEntries(
    lead.replies
      .map((reply) => outcomesByReplyId.get(reply.id))
      .filter((outcome) => outcome !== undefined)
      .map((outcome) => [outcome.replyId, outcome]),
  );
  const authorLabel = post.authorIdentifier
    ? `@${post.authorIdentifier}`
    : "Unknown author";
  const linkLabel =
    post.source === "threads" ? "Open on Threads" : "Open original post";

  return (
    <div className="space-y-5">
      <div>
        <Link
          href="/leads"
          className="inline-flex min-h-11 items-center gap-2 pr-3 text-[0.8125rem] font-medium text-body transition-colors hover:text-ink sm:min-h-9"
        >
          <IconArrowLeft className="h-4 w-4" />
          Back to leads
        </Link>
      </div>

      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className={`break-words ${pageTitleClass}`}>{authorLabel}</h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <StatusBadge status={lead.status} />
            <PriorityBadge priority={analysis.priority} />
            <CategoryBadge category={analysis.classification} />
            <ResultOriginBadge source={post.source} />
            {post.source === "demo" ? <TestDataBadge /> : null}
          </div>
          <p className="mt-2 text-xs text-muted">
            Saved {formatDateTime(lead.createdAt)}
            {post.publishedAt
              ? ` · Published ${formatDateTime(post.publishedAt)}`
              : ""}
          </p>
        </div>
        {post.permalink ? (
          <a
            href={post.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonSecondary} shrink-0`}
          >
            {linkLabel}
            <IconExternal className="h-4 w-4" />
          </a>
        ) : null}
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
        <div className="min-w-0 space-y-5">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="lead-post-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="lead-post-title" className={sectionTitleClass}>
                Post
              </h2>
              <span className="text-xs text-muted">{authorLabel}</span>
            </div>
            <p className="mt-4 whitespace-pre-line break-words text-[0.9375rem] leading-relaxed text-ink">
              {post.content}
            </p>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="lead-analysis-title">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 id="lead-analysis-title" className={sectionTitleClass}>
                    AI analysis
                  </h2>
                  <ReanalyzeButton leadId={lead.id} />
                </div>
                <p className="mt-3 text-sm font-medium text-ink">
                  {analysis.intent}
                </p>
                <p className="mt-1.5 break-words text-[0.8125rem] leading-relaxed text-body">
                  {analysis.explanation}
                </p>
              </div>
              <div className="shrink-0 rounded-control border border-accent-line bg-accent-soft px-4 py-3 text-center">
                <p className="text-xs font-medium text-accent-dark">Score</p>
                <p className="mt-1 font-display text-3xl font-semibold leading-none tracking-[-0.03em] tabular-nums text-accent-dark">
                  {analysis.score}
                  <span className="text-base font-normal">/100</span>
                </p>
                <p className="mt-1 text-xs font-medium text-accent-dark">
                  {analysis.priority} priority
                </p>
              </div>
            </div>

            {analysis.businessContext || requirements.length > 0 ? (
              <div className="mt-5 grid gap-4 rounded-[14px] border border-line bg-paper/60 p-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                    Business context
                  </h3>
                  <p className="mt-1.5 break-words text-[0.8125rem] leading-relaxed text-body">
                    {analysis.businessContext ?? "Not stated in the post."}
                  </p>
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                    Requirements
                  </h3>
                  {requirements.length > 0 ? (
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[0.8125rem] leading-relaxed text-body">
                      {requirements.map((requirement, index) => (
                        <li key={`${index}-${requirement}`} className="break-words">
                          {requirement}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
                      No specific requirements were extracted.
                    </p>
                  )}
                </div>
              </div>
            ) : null}

            <div className="mt-5">
              <ScoreBars analysis={analysis} />
            </div>

            <div className="mt-5 border-t border-line pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <ProviderBadge provider={analysis.modelProvider} />
              </div>
              <div className="mt-3">
                <AnalysisFeedback
                  analysisId={analysis.id}
                  initialFeedback={analysis.feedback}
                />
              </div>
              <p className="mt-2 text-xs text-muted">
                AI output can be wrong. Review before acting on it.
              </p>
            </div>
          </section>

          <LeadNotesPanel leadId={lead.id} initialNotes={lead.notes} />
        </div>

        <aside aria-label="Lead pipeline and reply drafts" className="min-w-0 space-y-5">
          <LeadControls leadId={lead.id} initialStatus={lead.status} />
          <LeadAutoReplyPanel
            leadId={lead.id}
            initialEligibility={autoReplyEligibility}
          />
          <ReplyPanel
            leadId={lead.id}
            initialReplies={lead.replies}
            sendReadiness={replySendReadiness}
            initialOutcomes={initialReplyOutcomes}
          />
        </aside>
      </div>
    </div>
  );
}
