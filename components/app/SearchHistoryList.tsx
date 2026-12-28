import Link from "next/link";
import {
  SEARCH_POST_LANGUAGE_LABELS,
  type SearchHistoryRecord,
  type SearchParameters,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import { SearchStatusBadge, SourceBadge, TestDataBadge } from "./Badges";
import HistoryDeleteButton from "./HistoryDeleteButton";
import { IconClock } from "./icons";
import { buttonSmall, emptyStateClass } from "./ui";

export function summarizeParameters(
  parameters: SearchParameters,
): string | null {
  const parts: string[] = [];
  if (parameters.plan && parameters.plan.queries.length > 0) {
    parts.push(`Queries: ${parameters.plan.queries.join(", ")}`);
  }
  if (parameters.dateFrom || parameters.dateTo) {
    parts.push(
      `${parameters.dateFrom ?? "any date"} to ${parameters.dateTo ?? "any date"}`,
    );
  }
  if (parameters.category) parts.push(parameters.category);
  if (parameters.language && parameters.language !== "all") {
    parts.push(
      `Language: ${SEARCH_POST_LANGUAGE_LABELS[parameters.language] ?? parameters.language}`,
    );
  }
  if (parameters.analysisStatus === "relevant") parts.push("Relevant only");
  if (parameters.analysisStatus === "not_relevant") {
    parts.push("Not relevant only");
  }
  if (parameters.analyze === false) parts.push("AI analysis off");
  if (typeof parameters.limit === "number") {
    parts.push(`Limit ${parameters.limit}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export default function SearchHistoryList({
  items,
  showDelete = false,
}: {
  items: SearchHistoryRecord[];
  showDelete?: boolean;
}) {
  if (items.length === 0) {
    return (
      <div className={emptyStateClass}>
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
          <IconClock className="h-5 w-5" />
        </span>
        <div>
          <p className="text-sm font-medium text-ink">No searches yet</p>
          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
            Your completed, partial, empty, and failed searches will be listed
            here.
          </p>
        </div>
      </div>
    );
  }

  return (
    <ul className="divide-y divide-line">
      {items.map((item) => {
        const params = summarizeParameters(item.parameters);
        const completedAt = item.completedAt ?? item.createdAt;
        return (
          <li key={item.id} className="py-3.5 first:pt-0 last:pb-0">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/history/${item.id}`}
                    className="min-w-0 break-words text-sm font-medium text-ink underline-offset-4 hover:text-accent hover:underline"
                  >
                    {item.keyword}
                  </Link>
                  <SourceBadge source={item.dataSource} />
                  {item.dataSource === "demo" ? <TestDataBadge /> : null}
                  <SearchStatusBadge status={item.status} />
                </div>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                  <span>
                    {item.resultCount}{" "}
                    {item.resultCount === 1 ? "result" : "results"}
                  </span>
                  <span aria-hidden="true">·</span>
                  <time dateTime={completedAt}>
                    {formatDateTime(completedAt)}
                  </time>
                  {item.errorCode ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[0.6875rem]">
                        {item.errorCode}
                      </span>
                    </>
                  ) : null}
                </p>
                {params ? (
                  <p className="mt-1 break-words text-xs text-muted">{params}</p>
                ) : null}
                {item.errorMessage ? (
                  <p className="mt-1.5 break-words text-xs leading-relaxed text-danger">
                    {item.errorMessage}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:ml-auto sm:shrink-0">
                <Link
                  href={`/history/${item.id}`}
                  className={`${buttonSmall} h-8 px-3 text-xs`}
                  aria-label={`View history details: ${item.keyword}`}
                >
                  {item.resultCount > 0 ? "View results" : "Details"}
                </Link>
                {showDelete ? (
                  <HistoryDeleteButton id={item.id} keyword={item.keyword} />
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
