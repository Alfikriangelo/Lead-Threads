import type { Metadata } from "next";
import Link from "next/link";
import SavedLocalLeadsTable from "@/components/app/SavedLocalLeadsTable";
import { IconSearch } from "@/components/app/icons";
import { buttonSecondary, pageTitleClass } from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { listLocalLeadsPageForUser } from "@/lib/services/local-leads";
import { localLeadListQuerySchema } from "@/lib/validation";

export const metadata: Metadata = {
  title: "Saved Local Leads",
  description:
    "Browse every local business lead saved from previous Google Maps searches in a filterable, paginated table.",
};

type SavedLocalLeadsPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function param(
  value: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export default async function SavedLocalLeadsPage({
  searchParams,
}: SavedLocalLeadsPageProps) {
  const user = await requireUser();
  const params = await searchParams;
  const parsed = localLeadListQuerySchema.safeParse({
    page: param(params.page),
    limit: param(params.limit) ?? 15,
    status: param(params.status),
    contact: param(params.contact),
    q: param(params.q),
  });
  const query = parsed.success
    ? parsed.data
    : localLeadListQuerySchema.parse({ limit: 15 });
  const pageResult = await listLocalLeadsPageForUser(user.id, query);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>Saved Local Leads</h1>
          <p className="mt-1 text-sm text-body">
            Businesses saved from past Google Maps searches.
          </p>
        </div>
        <Link href="/local-leads" className={`${buttonSecondary} shrink-0`}>
          <IconSearch className="h-4 w-4" />
          New search
        </Link>
      </header>

      <SavedLocalLeadsTable initialPage={pageResult} query={query} />
    </div>
  );
}
