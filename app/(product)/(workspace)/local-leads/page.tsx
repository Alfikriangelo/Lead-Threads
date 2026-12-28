import type { Metadata } from "next";
import LocalLeadsExplorer from "@/components/app/LocalLeadsExplorer";
import { eyebrowClass, pageTitleClass } from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { isGoogleMapsConfigured } from "@/lib/env";
import { listLocalLeadsForUser } from "@/lib/services/local-leads";

export const metadata: Metadata = {
  title: "Local Leads",
  description:
    "Discover local businesses on Google Maps, filter for businesses without a website, and keep them on a map with contact details.",
};

export default async function LocalLeadsPage() {
  const user = await requireUser();
  const leads = await listLocalLeadsForUser(user.id);
  const configured = isGoogleMapsConfigured();

  return (
    <div>
      <header>
        <p className={eyebrowClass}>Local discovery</p>
        <h1 className={`mt-2 ${pageTitleClass}`}>Local Leads</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
          Find local businesses such as coffee shops, salons, or clinics on
          Google Maps. Filter for places without a real website, then review
          their phone, address, rating, coordinates, and Google Maps link on
          the map. Mark a saved business as contacted to add it to the Local
          business leads group on the Leads page; local leads stay separate
          from Threads leads and never enter Threads reply automation.
        </p>
      </header>

      <LocalLeadsExplorer initialLeads={leads} configured={configured} />
    </div>
  );
}
