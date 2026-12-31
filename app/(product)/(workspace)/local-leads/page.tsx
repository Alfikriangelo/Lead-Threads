import type { Metadata } from "next";
import Link from "next/link";
import LocalLeadsExplorer from "@/components/app/LocalLeadsExplorer";
import { IconArrowRight, IconMap } from "@/components/app/icons";
import { buttonSecondary, pageTitleClass } from "@/components/app/ui";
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
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>Local Leads</h1>
          <p className="mt-1 text-sm text-body">
            Find businesses near you that need a website.
          </p>
        </div>
        <Link
          href="/local-leads/saved"
          className={`${buttonSecondary} shrink-0`}
        >
          <IconMap className="h-4 w-4" />
          Saved
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      <LocalLeadsExplorer configured={configured} />
    </div>
  );
}
