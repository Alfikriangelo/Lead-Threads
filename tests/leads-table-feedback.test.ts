import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

describe("leads table feedback controls", () => {
  it("renders Relevant and Not relevant feedback buttons per Threads lead row", async () => {
    const source = await fs.readFile(
      path.resolve(process.cwd(), "app/(product)/(workspace)/leads/page.tsx"),
      "utf8",
    );
    assert.match(
      source,
      /import AnalysisFeedback from "@\/components\/app\/AnalysisFeedback"/,
    );
    const tableStart = source.indexOf('<DataTable label="Threads leads table">');
    const tableEnd = source.indexOf("</DataTable>", tableStart);
    assert.ok(tableStart >= 0 && tableEnd > tableStart, "Threads leads table expected");
    const table = source.slice(tableStart, tableEnd);
    assert.match(table, /Feedback/);
    assert.match(
      table,
      /<AnalysisFeedback\s+analysisId=\{analysis\.id\}\s+initialFeedback=\{analysis\.feedback\}\s+compact\s+\/>/,
    );
    assert.equal(
      (table.match(/<AnalysisFeedback/g) ?? []).length,
      1,
      "Feedback controls should render once per table row",
    );
  });

  it("reuses the same feedback controls in the mobile lead cards", async () => {
    const source = await fs.readFile(
      path.resolve(process.cwd(), "app/(product)/(workspace)/leads/page.tsx"),
      "utf8",
    );
    const cardStart = source.indexOf('aria-label="Threads leads"');
    const tableStart = source.indexOf('<DataTable label="Threads leads table">');
    const cards = source.slice(cardStart, tableStart);
    assert.match(
      cards,
      /<AnalysisFeedback\s+analysisId=\{analysis\.id\}\s+initialFeedback=\{analysis\.feedback\}\s+compact\s+\/>/,
    );
  });
});
