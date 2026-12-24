import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDate, formatDateTime } from "@/lib/format";

describe("WIB date formatting", () => {
  it("formats timestamps in Asia/Jakarta (WIB) including day rollover", () => {
    assert.equal(formatDate("2026-12-23T18:00:00.000Z"), "Dec 24, 2026");
    assert.equal(
      formatDateTime("2026-12-23T18:00:00.000Z"),
      "Dec 24, 2026, 01:00 WIB",
    );
    assert.equal(
      formatDateTime("2026-12-24T00:00:00.000Z"),
      "Dec 24, 2026, 07:00 WIB",
    );
    assert.equal(
      formatDateTime("2026-12-24T16:59:00.000Z"),
      "Dec 24, 2026, 23:59 WIB",
    );
    assert.equal(
      formatDateTime("2026-12-24T17:00:00.000Z"),
      "Dec 25, 2026, 00:00 WIB",
    );
  });

  it("uses the fallback for missing or invalid values", () => {
    assert.equal(formatDate(null), "-");
    assert.equal(formatDate("not-a-date", "unknown"), "unknown");
    assert.equal(formatDateTime(undefined), "-");
    assert.equal(formatDateTime("", "n/a"), "n/a");
  });
});
