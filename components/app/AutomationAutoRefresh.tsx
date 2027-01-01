"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useTransition } from "react";
import { IconRefresh } from "./icons";
import { buttonSmall } from "./ui";

const DEFAULT_INTERVAL_MS = 30_000;

/**
 * Keeps server-rendered automation data fresh while the page stays open.
 * Refreshes when the tab becomes visible again and on a fixed interval while
 * visible. Uses router.refresh() so filters, pagination, and scroll position
 * are preserved while Server Components re-fetch the latest data.
 */
export default function AutomationAutoRefresh({
  intervalMs = DEFAULT_INTERVAL_MS,
}: {
  intervalMs?: number;
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();

  const refresh = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.visibilityState === "hidden") return;
    startTransition(() => {
      router.refresh();
    });
  }, [router]);

  useEffect(() => {
    const timer = window.setInterval(refresh, intervalMs);

    function onVisibilityChange() {
      if (document.visibilityState === "visible") refresh();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [intervalMs, refresh]);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-1.5 w-1.5 rounded-full bg-positive"
          aria-hidden="true"
        />
        Auto-updates every {Math.max(1, Math.round(intervalMs / 1000))}s
      </span>
      <button
        type="button"
        onClick={refresh}
        disabled={refreshing}
        className={`${buttonSmall} min-h-8 px-2.5 text-[0.6875rem]`}
      >
        <IconRefresh
          className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
        />
        {refreshing ? "Refreshing..." : "Refresh"}
      </button>
    </div>
  );
}
