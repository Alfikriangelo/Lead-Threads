import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countSearchResultCategories,
  filterSearchResultsByCategories,
  type LeadAnalysisRecord,
  type LeadCategory,
  type PostRecord,
  type SearchResultItem,
} from "@/lib/domain";

function makeItem(
  id: string,
  category: LeadCategory | null,
): SearchResultItem {
  const post: PostRecord = {
    id,
    userId: "user-1",
    source: "ckelepel_threads",
    externalPostId: `ext-${id}`,
    authorIdentifier: `author-${id}`,
    content: `Post ${id}`,
    permalink: null,
    publishedAt: "2026-12-24T00:00:00.000Z",
    retrievedAt: "2026-12-24T00:00:00.000Z",
    createdAt: "2026-12-24T00:00:00.000Z",
  };
  const analysis: LeadAnalysisRecord | null = category
    ? {
        id: `analysis-${id}`,
        postId: id,
        userId: "user-1",
        isRelevant: category !== "Not Relevant",
        classification: category,
        intent: "Test intent",
        businessContext: null,
        requirements: [],
        intentScore: 50,
        relevanceScore: 50,
        specificityScore: 50,
        opportunityScore: 50,
        score: 50,
        priority: "Medium",
        explanation: "Test explanation.",
        suggestedReply: null,
        modelProvider: "groq:test",
        feedback: null,
        createdAt: "2026-12-24T00:00:00.000Z",
      }
    : null;
  return {
    post,
    analysis,
    analysisStatus: analysis ? "completed" : "pending",
    analysisAttempts: 0,
    leadId: null,
  };
}

describe("search result category filters", () => {
  const items = [
    makeItem("1", "Website Development Needed"),
    makeItem("2", "E-commerce Website Needed"),
    makeItem("3", "Website Development Needed"),
    makeItem("4", "Not Relevant"),
    makeItem("5", null),
  ];

  it("shows every result when no category is selected (any category)", () => {
    assert.deepEqual(
      filterSearchResultsByCategories(items, []).map((item) => item.post.id),
      ["1", "2", "3", "4", "5"],
    );
  });

  it("shows only results matching a single selected category", () => {
    assert.deepEqual(
      filterSearchResultsByCategories(items, ["Website Development Needed"]).map(
        (item) => item.post.id,
      ),
      ["1", "3"],
    );
  });

  it("supports selecting two or more categories and hides unanalyzed posts", () => {
    assert.deepEqual(
      filterSearchResultsByCategories(items, [
        "Website Development Needed",
        "E-commerce Website Needed",
      ]).map((item) => item.post.id),
      ["1", "2", "3"],
    );
    assert.deepEqual(
      filterSearchResultsByCategories(items, [
        "Not Relevant",
        "E-commerce Website Needed",
      ]).map((item) => item.post.id),
      ["2", "4"],
    );
  });

  it("counts only categories present in the current results in canonical order", () => {
    assert.deepEqual(countSearchResultCategories(items), [
      { category: "Website Development Needed", count: 2 },
      { category: "E-commerce Website Needed", count: 1 },
      { category: "Not Relevant", count: 1 },
    ]);
  });
});
