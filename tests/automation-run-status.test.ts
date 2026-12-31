import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  estimateAnalysisBacklogEtaMs,
  formatBacklogEta,
  presentAutomationRun,
  summarizeAnalysisProgress,
} from "@/lib/services/automation-run-status";

const pendingMessage =
  "Some leads will be saved automatically as analysis continues. Auto-reply continues automatically as more posts finish analyzing. Some analyses are still queued and will continue automatically in the background.";

describe("automation run presentation", () => {
  it("keeps completed inline runs unchanged", () => {
    const view = presentAutomationRun(
      { status: "success", analysisPending: false, errorMessage: null },
      null,
    );
    assert.deepEqual(view, {
      status: "success",
      errorMessage: null,
      analysisProgress: "inline",
      analysisNote: null,
      analysisProgressText: null,
      analysisEtaText: null,
      analysisResolved: false,
    });
  });

  it("shows background analysis in progress while the history is still active", () => {
    const view = presentAutomationRun(
      { status: "partial", analysisPending: true, errorMessage: pendingMessage },
      { status: "running", errorMessage: null, completedAt: null },
      { completed: 2, total: 5 },
    );
    assert.equal(view.status, "partial");
    assert.equal(view.errorMessage, pendingMessage);
    assert.equal(view.analysisProgress, "pending");
    assert.match(view.analysisNote ?? "", /in progress/i);
    assert.equal(view.analysisProgressText, "2/5 analyzed");
    assert.equal(view.analysisEtaText, "<1m");
    assert.equal(view.analysisResolved, false);
  });

  it("resolves stale pending notes to success once the queue finishes", () => {
    const view = presentAutomationRun(
      { status: "partial", analysisPending: true, errorMessage: pendingMessage },
      { status: "completed", errorMessage: null, completedAt: "2026-12-26T20:08:00.000Z" },
      { completed: 5, total: 5 },
    );
    assert.equal(view.status, "success");
    assert.equal(view.errorMessage, null);
    assert.equal(view.analysisProgress, "finished");
    assert.equal(view.analysisNote, "Background analysis finished");
    assert.equal(view.analysisProgressText, "5/5 analyzed");
    assert.equal(view.analysisEtaText, null);
    assert.equal(view.analysisResolved, true);
  });

  it("keeps unrelated notes when background analysis finishes", () => {
    const view = presentAutomationRun(
      {
        status: "partial",
        analysisPending: true,
        errorMessage: `Auto-send is enabled, but sending replies is currently unavailable. ${pendingMessage}`,
      },
      { status: "completed", errorMessage: null, completedAt: "2026-12-26T20:08:00.000Z" },
    );
    assert.equal(view.status, "partial");
    assert.equal(
      view.errorMessage,
      "Auto-send is enabled, but sending replies is currently unavailable.",
    );
    assert.equal(view.analysisProgress, "finished");
    assert.equal(view.analysisResolved, true);
  });

  it("surfaces background failures once the queue finishes partially", () => {
    const view = presentAutomationRun(
      { status: "partial", analysisPending: true, errorMessage: pendingMessage },
      {
        status: "partial",
        errorMessage: "AI analysis failed for 1 of 8 posts. Retry failed analyses.",
        completedAt: "2026-12-26T20:08:00.000Z",
      },
    );
    assert.equal(view.status, "partial");
    assert.equal(
      view.errorMessage,
      "AI analysis failed for 1 of 8 posts. Retry failed analyses.",
    );
    assert.equal(view.analysisProgress, "finished_with_errors");
    assert.equal(view.analysisResolved, true);
  });

  it("summarizes completed/total progress and backlog ETA", () => {
    assert.deepEqual(
      summarizeAnalysisProgress([
        { analysis: { id: "a" } as never, analysisStatus: "completed" },
        { analysis: null, analysisStatus: "failed" },
        { analysis: null, analysisStatus: "pending" },
      ]),
      { completed: 1, total: 3 },
    );
    assert.equal(estimateAnalysisBacklogEtaMs(0), null);
    // 10 requests/min and 6s pacing both mean 6s per queued AI request.
    assert.equal(estimateAnalysisBacklogEtaMs(10), 60_000);
    assert.equal(formatBacklogEta(30_000), "<1m");
    assert.equal(formatBacklogEta(60_000), "1m");
    assert.equal(formatBacklogEta(61_000), "2m");
    assert.equal(formatBacklogEta(3_660_000), "1h 1m");
  });
});
