import type { Metadata } from "next";
import Link from "next/link";
import ContentAutomationPanel from "@/components/app/ContentAutomationPanel";
import ContentSettingsForm from "@/components/app/ContentSettingsForm";
import { IconAlert, IconArrowRight, IconSettings } from "@/components/app/icons";
import {
  alertWarningClass,
  cardClass,
  cardPad,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { getContentDashboardData } from "@/lib/services/content";

export const metadata: Metadata = {
  title: "Tech Content",
  description:
    "Preview, edit, approve, and publish daily tech Threads posts with performance insights.",
};

export default async function ContentPage() {
  await requireUser();
  const result = await getContentDashboardData();

  if (!result.available) {
    return (
      <div className="space-y-5">
        <header>
          <h1 className="font-display text-[1.6rem] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[1.9rem]">
            Tech Content
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-body">
            Two standalone tech posts per WIB day with preview, approval,
            publishing, and insight-driven scheduling.
          </p>
        </header>
        <div className={alertWarningClass} role="status">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{result.reason}</span>
        </div>
      </div>
    );
  }

  const dashboard = result.data;
  return (
    <div className="space-y-5">
      <ContentAutomationPanel
        key={dashboard.settings.updatedAt}
        initial={dashboard}
        maxChars={dashboard.maxChars}
      />

      <section className={cardClass} aria-labelledby="content-settings-title">
        <div className={`${cardPad} border-b border-line`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="content-settings-title" className={sectionTitleClass}>
              Content automation settings
            </h2>
            <Link
              href="/settings#tech-content-automation"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <IconSettings className="h-3.5 w-3.5" />
              Also in Settings
              <IconArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
        <div className={cardPad}>
          <ContentSettingsForm
            initial={dashboard.settings}
            slotSelection={dashboard.slotSelection}
            connectionStatus={dashboard.connectionStatus}
            available
          />
        </div>
      </section>
    </div>
  );
}
