import type {
  LocalBusinessLeadRecord,
} from "@/lib/domain";
import type {
  LocalLeadContactCounts,
  LocalLeadListQuery,
  LocalLeadPageResult,
  LocalLeadStatusCounts,
} from "@/lib/store/types";

function normalizePage(value: number | undefined): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(10_000, Math.max(1, Math.floor(value ?? 1)));
}

function normalizeLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return 15;
  return Math.min(100, Math.max(1, Math.floor(value ?? 15)));
}

export function localLeadMatchesQuery(
  lead: LocalBusinessLeadRecord,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [lead.name, lead.category ?? "", lead.address ?? "", lead.phone ?? ""]
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

export function sortLocalLeads(
  leads: readonly LocalBusinessLeadRecord[],
  sort: LocalLeadListQuery["sort"],
): LocalBusinessLeadRecord[] {
  const items = [...leads];
  if (sort === "contacted") {
    return items.sort(
      (a, b) =>
        (b.contactedAt ?? b.updatedAt).localeCompare(
          a.contactedAt ?? a.updatedAt,
        ) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.id.localeCompare(a.id),
    );
  }
  return items.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) ||
      b.createdAt.localeCompare(a.createdAt) ||
      b.id.localeCompare(a.id),
  );
}

/**
 * Applies scope, filters, counts, sorting, and pagination for local leads in
 * one place so stores and fallbacks return identical page shapes.
 */
export function buildLocalLeadPage(
  leads: readonly LocalBusinessLeadRecord[],
  query: LocalLeadListQuery,
): LocalLeadPageResult {
  const page = normalizePage(query.page);
  const limit = normalizeLimit(query.limit);
  const placeIdSet =
    query.placeIds !== undefined ? new Set(query.placeIds) : null;
  const scoped = placeIdSet
    ? leads.filter((lead) => placeIdSet.has(lead.placeId))
    : [...leads];

  const statusCounts: LocalLeadStatusCounts = {
    all: scoped.length,
    NO_WEBSITE: 0,
    SOCIAL_ONLY: 0,
    HAS_WEBSITE: 0,
  };
  const contactCounts: LocalLeadContactCounts = {
    all: scoped.length,
    contacted: 0,
    uncontacted: 0,
  };
  for (const lead of scoped) {
    statusCounts[lead.websiteStatus] += 1;
    if (lead.contacted) contactCounts.contacted += 1;
    else contactCounts.uncontacted += 1;
  }

  const filtered = scoped.filter((lead) => {
    if (
      query.websiteStatus !== undefined &&
      lead.websiteStatus !== query.websiteStatus
    ) {
      return false;
    }
    if (query.contact === "contacted" && !lead.contacted) return false;
    if (query.contact === "uncontacted" && lead.contacted) return false;
    if (query.query && !localLeadMatchesQuery(lead, query.query)) return false;
    return true;
  });
  const sorted = sortLocalLeads(filtered, query.sort);
  const start = (page - 1) * limit;
  const items = sorted.slice(start, start + limit);
  return {
    items,
    page,
    limit,
    total: sorted.length,
    scopeTotal: scoped.length,
    hasMore: start + items.length < sorted.length,
    statusCounts,
    contactCounts,
  };
}
