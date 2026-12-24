import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getQuickSearchDateRange,
  getWibDateString,
  isWithinWibDateRange,
  SEARCH_DATE_PRESET_OPTIONS,
} from "@/lib/search-date-range";

describe("search date presets", () => {
  it("resolves quick ranges from the WIB calendar date", () => {
    const now = new Date("2026-12-23T18:00:00.000Z");
    assert.equal(getWibDateString(now), "2026-12-24");
    assert.deepEqual(getQuickSearchDateRange("24h", now), {
      dateFrom: "2026-12-23",
      dateTo: "2026-12-24",
    });
    assert.deepEqual(getQuickSearchDateRange("1w", now), {
      dateFrom: "2026-12-18",
      dateTo: "2026-12-24",
    });
    assert.deepEqual(getQuickSearchDateRange("1m", now), {
      dateFrom: "2026-11-24",
      dateTo: "2026-12-24",
    });
  });

  it("clamps month-end dates and crosses year boundaries", () => {
    assert.deepEqual(
      getQuickSearchDateRange("1m", new Date("2026-03-31T05:00:00.000Z")),
      { dateFrom: "2026-02-28", dateTo: "2026-03-31" },
    );
    assert.deepEqual(
      getQuickSearchDateRange("1w", new Date("2026-01-02T05:00:00.000Z")),
      { dateFrom: "2025-12-27", dateTo: "2026-01-02" },
    );
  });

  it("offers any time, 24h, 1 week, 1 month, and custom options", () => {
    assert.deepEqual(
      SEARCH_DATE_PRESET_OPTIONS.map((option) => option.id),
      ["any", "24h", "1w", "1m", "custom"],
    );
  });

  it("filters timestamps by inclusive WIB calendar dates", () => {
    // 17:30 UTC on Dec 20 is already Dec 21 in WIB (UTC+7).
    assert.equal(
      isWithinWibDateRange(
        "2026-12-20T17:30:00.000Z",
        "2026-12-21",
        "2026-12-21",
      ),
      true,
    );
    assert.equal(
      isWithinWibDateRange(
        "2026-12-20T16:30:00.000Z",
        "2026-12-21",
        "2026-12-21",
      ),
      false,
    );
    assert.equal(
      isWithinWibDateRange("2026-12-21T16:59:59.000Z", "2026-12-21", "2026-12-21"),
      true,
    );
    assert.equal(
      isWithinWibDateRange("2026-12-21T17:00:00.000Z", "2026-12-21", "2026-12-21"),
      false,
    );
    assert.equal(isWithinWibDateRange(null, "2026-12-21", undefined), false);
    assert.equal(isWithinWibDateRange("invalid", undefined, "2026-12-21"), false);
    assert.equal(isWithinWibDateRange(null), true);
  });
});
