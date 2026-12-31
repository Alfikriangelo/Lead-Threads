import type { Metadata } from "next";
import Link from "next/link";
import SavedLocalLeadsTable from "@/components/app/SavedLocalLeadsTable";
import { IconSearch } from "@/components/app/icons";
import {
  buttonSecondary,
  eyebrowClass,
  pageTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { listLocalLeadsForUser } from "@/lib/services/local-leads";

export const metadata: Metadata = {
  title: "Saved Local Leads",
  description:
    "Browse every local business lead saved from previous Google Maps searches in a filterable table.",
};

export default async function SavedLocalLeadsPage() {
  const user = await requireUser();
  const leads = await listLocalLeadsForUser(user.id);

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Local discovery</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Saved Local Leads</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            Every local business saved from your Google Maps searches, in one
            table. Use this page to review, filter, mark contacted, or remove
            previously saved leads without mixing them into a new search.
          </p>
        </div>
        <Link href="/local-leads" className={`${buttonSecondary} shrink-0`}>
          <IconSearch className="h-4 w-4" />
          Find new leads
        </Link>
      </header>

      <SavedLocalLeadsTable initialLeads={leads} />
    </div>
  );
}
