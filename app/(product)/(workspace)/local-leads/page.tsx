import type { Metadata } from "next";
import Link from "next/link";
import LocalLeadsExplorer from "@/components/app/LocalLeadsExplorer";
import { IconArrowRight, IconMap } from "@/components/app/icons";
import {
  buttonSecondary,
  eyebrowClass,
  pageTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { isGoogleMapsConfigured } from "@/lib/env";

export const metadata: Metadata = {
  title: "Local Leads",
  description:
    "Search Google Maps for local businesses without a real website and review only the results from your current search.",
};

export default async function LocalLeadsPage() {
  await requireUser();
  const configured = isGoogleMapsConfigured();

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Local discovery</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Local Leads</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            Find local businesses such as coffee shops, salons, or clinics on
            Google Maps. This page shows only the results of your current
            search. Previously saved local leads live in their own table page,
            and contacted businesses still appear in the Local business leads
            group on the Leads page.
          </p>
        </div>
        <Link
          href="/local-leads/saved"
          className={`${buttonSecondary} shrink-0`}
        >
          <IconMap className="h-4 w-4" />
          Saved Local Leads
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      <LocalLeadsExplorer configured={configured} />
    </div>
  );
}
