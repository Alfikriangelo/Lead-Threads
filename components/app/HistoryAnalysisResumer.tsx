"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { apiRequest } from "@/lib/client";

type ProcessQueueResponse = {
  history: { id: string; status: string } | null;
  processed: number;
  remaining: number;
  done: boolean;
  hasActive: boolean;
};

/**
 * Drains abandoned queued/running analyses while a history list page is open.
 * SearchResultsSection handles the history currently in view; this component
 * resumes every other unfinished history so list badges do not stay stuck on
 * "Analyzing..." after the user navigated away from the results page.
 */
export default function HistoryAnalysisResumer({
  excludeHistoryId,
}: {
  excludeHistoryId?: string;
}) {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let failures = 0;
    let idleRounds = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (delay: number) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      // Keep resuming while the tab is in the background too; browsers throttle
      // timers there, so use a slightly slower floor instead of stopping.
      const effectiveDelay =
        document.visibilityState === "hidden" ? Math.max(delay, 1_000) : delay;
      timer = setTimeout(() => {
        void tick();
      }, effectiveDelay);
    };

    async function tick() {
      if (cancelled || inFlight) return;
      inFlight = true;
      const query = excludeHistoryId
        ? `?exclude=${encodeURIComponent(excludeHistoryId)}`
        : "";
      const result = await apiRequest<ProcessQueueResponse>(
        `/api/search-history/process${query}`,
        { method: "POST" },
      );
      inFlight = false;
      if (cancelled) return;
      if (!result.ok) {
        failures += 1;
        // Keep retrying with capped backoff instead of giving up permanently on
        // a transient network/route error while there may still be active work.
        schedule(Math.min(60_000, 2_000 * 2 ** Math.min(failures - 1, 5)));
        return;
      }
      failures = 0;
      const { processed, done, hasActive } = result.data;
      // A finished history changes the server-rendered list badge; refresh so
      // the old "Analyzing..." label is replaced with the final status.
      if (done && result.data.history) {
        router.refresh();
      }
      if (!hasActive) return;
      if (processed > 0) {
        idleRounds = 0;
        schedule(250);
      } else {
        idleRounds += 1;
        schedule(Math.min(10_000, 1_500 * 2 ** Math.min(idleRounds, 3)));
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        if (timer) clearTimeout(timer);
        void tick();
      }
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    void tick();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (timer) clearTimeout(timer);
    };
  }, [excludeHistoryId, router]);

  return null;
}
