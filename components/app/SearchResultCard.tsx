"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { SearchResultItem } from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import AnalysisFeedback from "./AnalysisFeedback";
import {
  CategoryBadge,
  PriorityBadge,
  ProviderBadge,
  ResultOriginBadge,
  TestDataBadge,
} from "./Badges";
import ScoreBars from "./ScoreBars";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconExternal,
  IconRefresh,
  IconSparkles,
} from "./icons";
import {
  alertErrorClass,
  buttonSmall,
  buttonSmallPrimary,
} from "./ui";

function PostDetails({ item }: { item: SearchResultItem }) {
  const { post } = item;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <ResultOriginBadge
          source={post.source}
          communityId={post.communityId}
        />
        {post.source === "demo" ? <TestDataBadge /> : null}
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="break-words text-sm font-semibold text-ink">
          {post.authorIdentifier ? `@${post.authorIdentifier}` : "Unknown author"}
        </span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        {post.publishedAt ? (
          <time dateTime={post.publishedAt} className="text-xs text-muted">
            {formatDateTime(post.publishedAt)}
          </time>
        ) : (
          <span className="text-xs text-muted">Date not provided</span>
        )}
      </div>
      <p className="mt-2.5 whitespace-pre-line break-words text-[0.9375rem] leading-relaxed text-body">
        {post.content}
      </p>
      {post.permalink ? (
        <a
          href={post.permalink}
          target="_blank"
          rel="noopener noreferrer"
          className={`${buttonSmall} mt-2.5 h-10 w-fit px-3 text-xs sm:h-9`}
        >
          Open post
          <IconExternal className="h-3.5 w-3.5" />
        </a>
      ) : null}
    </>
  );
}

function AnalysisDetails({
  item,
  analyze,
  aiAnalysisCap,
}: {
  item: SearchResultItem;
  analyze: boolean;
  aiAnalysisCap: number;
}) {
  const { analysis } = item;
  const requirements = Array.isArray(analysis?.requirements)
    ? analysis.requirements
    : [];
  const analysisStatus =
    item.analysisStatus ??
    (analysis ? "completed" : item.analysisError ? "failed" : "pending");

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {analysis ? (
          <>
            <CategoryBadge category={analysis.classification} />
            <PriorityBadge priority={analysis.priority} />
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-accent-dark">
              Score {analysis.score}/100
            </span>
          </>
        ) : analysisStatus === "pending" || analysisStatus === "running" ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-accent-dark">
            <IconRefresh className="h-3 w-3 animate-spin" />
            {analysisStatus === "running"
              ? "Analyzing..."
              : item.analysisDeferred
                ? "Queued in background"
                : "Queued for AI"}
          </span>
        ) : analysisStatus === "failed" ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f2c6c1] bg-danger-soft px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-danger">
            <IconAlert className="h-3 w-3" />
            Analysis failed
          </span>
        ) : (
          <span className="inline-flex items-center rounded-full border border-line bg-paper px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-muted">
            Not analyzed
          </span>
        )}
      </div>

      {analysis ? (
        <div className="mt-3 rounded-xl border border-line bg-paper/70 p-3.5">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconSparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="break-words text-sm font-medium text-ink">
                {analysis.intent}
              </p>
              <p className="mt-1 break-words text-[0.8125rem] leading-relaxed text-body">
                {analysis.explanation}
              </p>
              {analysis.businessContext ? (
                <p className="mt-2 break-words text-xs leading-relaxed text-muted">
                  Business context: {analysis.businessContext}
                </p>
              ) : null}
              {requirements.length > 0 ? (
                <p className="mt-1 break-words text-xs leading-relaxed text-muted">
                  Requirements: {requirements.join(", ")}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <ProviderBadge provider={analysis.modelProvider} />
              </div>
            </div>
          </div>
          <div className="mt-3 border-t border-line pt-3">
            <ScoreBars analysis={analysis} compact />
          </div>
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-dashed border-line-strong bg-paper/70 p-3.5 text-[0.8125rem] leading-relaxed text-muted">
          {analysisStatus === "pending" || analysisStatus === "running" ? (
            <span className="flex items-start gap-2">
              <IconRefresh className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent" />
              <span>
                <span className="font-medium text-ink">
                  {item.analysisDeferred
                    ? "Queued for background AI analysis... "
                    : "Analyzing this post with AI... "}
                </span>
                The post is already saved.{" "}
                {item.analysisDeferred
                  ? "It is past the initial priority batch and will be analyzed automatically in background batches; this row updates when it completes."
                  : "This row updates automatically when its analysis completes."}
              </span>
            </span>
          ) : analysisStatus === "failed" ? (
            <span>
              <span className="font-medium text-ink">
                AI analysis failed for this post.{" "}
              </span>
              {item.analysisError ?? "The analysis could not be completed."}
              {item.analysisAttempts
                ? ` Attempts: ${item.analysisAttempts}.`
                : ""}{" "}
              Use Retry failed above to process only failed or pending posts
              again, or save it as a lead with a basic relevant/not-relevant
              classification.
            </span>
          ) : item.analysisError ? (
            <span>
              <span className="font-medium text-ink">
                {analysisStatus === "skipped"
                  ? "Post not analyzed. "
                  : "AI analysis unavailable. "}
              </span>
              {item.analysisError}
            </span>
          ) : analyze ? (
            <span>
              This post is queued for AI analysis. The first {aiAnalysisCap}{" "}
              prioritized results are processed first and this row updates when
              its background batch completes.
            </span>
          ) : (
            <span>
              AI analysis was turned off for this search, so this post was
              stored without a score.
            </span>
          )}
        </div>
      )}

      {analysis ? (
        <div className="mt-3">
          <AnalysisFeedback
            analysisId={analysis.id}
            initialFeedback={analysis.feedback}
          />
        </div>
      ) : null}
    </>
  );
}

export default function SearchResultCard({
  item,
  analyze = true,
  aiAnalysisCap = 10,
  variant = "row",
}: {
  item: SearchResultItem;
  analyze?: boolean;
  aiAnalysisCap?: number;
  variant?: "row" | "card";
}) {
  const router = useRouter();
  const { post, analysis } = item;
  const analysisStatus =
    item.analysisStatus ??
    (analysis ? "completed" : item.analysisError ? "failed" : "pending");
  const canSave =
    Boolean(analysis) ||
    analysisStatus === "failed" ||
    analysisStatus === "skipped";
  const [leadId, setLeadId] = useState<string | null>(item.leadId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function saveLead() {
    if (saving || !canSave || leadId) return;
    setSaveError(null);
    setSaving(true);
    const result = await apiRequest<{ lead: { id: string } }>("/api/leads", {
      method: "POST",
      json: analysis
        ? { postId: post.id, analysisId: analysis.id }
        : { postId: post.id },
    });
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.error.message);
      return;
    }
    setLeadId(result.data.lead.id);
    router.refresh();
  }

  const actions = (
    <div className="flex flex-col gap-2">
      {leadId ? (
        <Link
          href={`/leads/${leadId}`}
          className={`${buttonSmall} min-h-11 justify-center sm:min-h-9`}
        >
          <IconCheck className="h-3.5 w-3.5 text-positive" />
          Saved to leads
          <IconArrowRight className="h-3.5 w-3.5" />
        </Link>
      ) : canSave ? (
        <button
          type="button"
          className={`${buttonSmallPrimary} min-h-11 justify-center sm:min-h-9`}
          onClick={() => void saveLead()}
          disabled={saving}
        >
          {saving ? "Saving..." : "Save as lead"}
        </button>
      ) : (
        <span className="text-xs text-muted">Awaiting analysis</span>
      )}
    </div>
  );

  const saveErrorBlock = saveError ? (
    <div className={`${alertErrorClass} mt-3`} role="alert">
      <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{saveError}</span>
    </div>
  ) : null;

  if (variant === "card") {
    return (
      <li className="min-w-0 rounded-card border border-line bg-surface p-4 shadow-card">
        <PostDetails item={item} />
        <div className="mt-4 border-t border-line pt-4">
          <AnalysisDetails
            item={item}
            analyze={analyze}
            aiAnalysisCap={aiAnalysisCap}
          />
          {saveErrorBlock}
          <div className="mt-4">{actions}</div>
        </div>
      </li>
    );
  }

  return (
    <tr className="align-top">
      <td className="px-4 py-4 align-top">
        <div className="min-w-[220px] max-w-[400px] space-y-2">
          <PostDetails item={item} />
        </div>
      </td>

      <td className="px-4 py-4 align-top">
        <div className="min-w-[280px] max-w-[460px]">
          <AnalysisDetails
            item={item}
            analyze={analyze}
            aiAnalysisCap={aiAnalysisCap}
          />
          {saveErrorBlock}
        </div>
      </td>

      <td className="px-4 py-4 align-top">
        <div className="min-w-[124px]">{actions}</div>
      </td>
    </tr>
  );
}
