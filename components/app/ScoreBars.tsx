import type { LeadAnalysisRecord } from "@/lib/domain";

const ROWS = [
  {
    key: "intentScore",
    label: "Intent",
    hint: "How clearly the author wants to buy, build, or hire",
  },
  {
    key: "relevanceScore",
    label: "Relevance",
    hint: "How well the post fits website development services",
  },
  {
    key: "specificityScore",
    label: "Specificity",
    hint: "How much concrete scope, budget, timeline, or feature detail is present",
  },
  {
    key: "opportunityScore",
    label: "Opportunity",
    hint: "How actionable it is to reply now",
  },
] as const;

type ScoreBarsProps = {
  analysis: Pick<
    LeadAnalysisRecord,
    | "intentScore"
    | "relevanceScore"
    | "specificityScore"
    | "opportunityScore"
  >;
  compact?: boolean;
};

export default function ScoreBars({ analysis, compact = false }: ScoreBarsProps) {
  return (
    <dl className={compact ? "grid gap-x-6 gap-y-2.5 sm:grid-cols-2" : "space-y-3.5"}>
      {ROWS.map((row) => {
        const value = Math.max(0, Math.min(100, analysis[row.key]));
        const tone =
          value >= 75
            ? "bg-accent"
            : value >= 50
              ? "bg-[#7d8fff]"
              : "bg-[#b8bdd0]";
        return (
          <div
            key={row.key}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3"
          >
            <dt className="text-xs font-medium text-body" title={row.hint}>
              {row.label}
            </dt>
            <dd className="font-mono text-xs font-medium text-ink">
              {value}
              <span className="text-muted">/100</span>
            </dd>
            <dd
              aria-hidden="true"
              className={`col-span-2 mt-1.5 overflow-hidden rounded-full bg-paper ${
                compact ? "h-1.5" : "h-2"
              }`}
            >
              <div
                className={`h-full rounded-full ${tone}`}
                style={{ width: `${value}%` }}
              />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
