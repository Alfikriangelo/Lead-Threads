import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeLeadScore,
  normalizeDataSource,
  priorityFromScore,
} from "@/lib/domain";
import {
  normalizeAiAnalysis,
  rawAiAnalysisSchema,
} from "@/lib/ai/schema";
import {
  demoRequestSchema,
  hasUnsupportedKeys,
  leadListQuerySchema,
  normalizeKeywords,
  safeNextPath,
  saveLeadSchema,
  searchScheduleSchema,
  searchSchema,
  unsupportedKeysMessage,
} from "@/lib/validation";

function validRawAnalysis(overrides: Record<string, unknown> = {}) {
  return {
    is_relevant: true,
    category: "Website Development Needed",
    post_intent: "needs_service",
    topics: ["website"],
    intent: "Needs a new business website",
    business_context: "A local bakery",
    requirements: ["Menu page"],
    intent_score: 80,
    relevance_score: 85,
    specificity_score: 70,
    opportunity_score: 75,
    explanation: "The author asks for help building a website.",
    suggested_reply: "Happy to help with your bakery website.",
    ...overrides,
  };
}

describe("search validation", () => {
  it("normalizes, trims, and deduplicates keywords case-insensitively", () => {
    assert.deepEqual(
      normalizeKeywords([" Web   App ", "web app", "", "Online Store"]),
      ["Web App", "Online Store"],
    );
  });

  it("accepts multiple keywords and legacy single keyword, with defaults", () => {
    const parsed = searchSchema.parse({
      keywords: ["web app", "online store", "web app"],
      keyword: "website",
      source: "mock",
    });
    assert.equal(parsed.source, "demo");
    assert.deepEqual(parsed.keywords, ["web app", "online store", "website"]);
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.analyze, true);
  });

  it("accepts a goal without keywords and forces AI analysis for goal searches", () => {
    const parsed = searchSchema.parse({
      goal: "  Saya ingin mencari customer yang butuh website  ",
      source: "demo",
      analyze: false,
    });
    assert.equal(parsed.goal, "Saya ingin mencari customer yang butuh website");
    assert.deepEqual(parsed.keywords, []);
    assert.equal(parsed.analyze, true);

    const withKeywords = searchSchema.parse({
      goal: "cari info loker web developer",
      keywords: ["web developer"],
      source: "demo",
    });
    assert.deepEqual(withKeywords.keywords, ["web developer"]);
  });

  it("rejects an empty goal with no keywords and too-short goals", () => {
    assert.equal(searchSchema.safeParse({ source: "demo" }).success, false);
    assert.equal(
      searchSchema.safeParse({ goal: "   ", source: "demo" }).success,
      false,
    );
    assert.equal(
      searchSchema.safeParse({ goal: "hi", source: "demo" }).success,
      false,
    );
  });

  it("normalizes PRD source aliases and rejects manual as a search source", () => {
    assert.equal(normalizeDataSource("mock"), "demo");
    assert.equal(normalizeDataSource("threads_authorized_api"), "threads");
    assert.equal(normalizeDataSource("ckpelel_threads"), "ckelepel_threads");
    assert.equal(normalizeDataSource("manual_import"), "manual");
    assert.equal(
      searchSchema.parse({ keywords: ["website"], source: "threads_authorized_api" }).source,
      "threads",
    );
    assert.equal(
      searchSchema.safeParse({ keywords: ["website"], source: "manual_import" }).success,
      false,
    );
  });

  it("maps the legacy home-feed source to the combined live Threads source", () => {
    assert.equal(
      searchSchema.parse({ keywords: ["website"], source: "threads_home_feed" })
        .source,
      "ckelepel_threads",
    );
    assert.equal(
      searchScheduleSchema.parse({
        keywords: ["website"],
        source: "threads_home_feed",
      }).source,
      "ckelepel_threads",
    );
  });

  it("validates the optional post language filter", () => {
    assert.equal(
      searchSchema.parse({ keywords: ["website"], source: "demo" }).language,
      "all",
    );
    assert.equal(
      searchSchema.parse({
        keywords: ["website"],
        source: "demo",
        language: "id",
      }).language,
      "id",
    );
    assert.equal(
      searchSchema.parse({
        keywords: ["website"],
        source: "demo",
        language: "en",
      }).language,
      "en",
    );
    assert.equal(
      searchSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        language: "fr",
      }).success,
      false,
    );
  });

  it("validates owner-selected Threads Communities on live Threads searches", () => {
    const ai = "18399895213044171";
    const tech = "18385410463067787";
    const parsed = searchSchema.parse({
      keywords: ["website"],
      source: "ckelepel_threads",
      communityIds: [ai, tech, ai],
    });
    assert.deepEqual(parsed.communityIds, [ai, tech]);
    assert.deepEqual(
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
      }).communityIds,
      [],
    );
    assert.deepEqual(
      searchSchema.parse({
        keywords: ["website"],
        source: "threads_home_feed",
        communityIds: [ai],
      }).communityIds,
      [ai],
    );
    for (const candidate of [
      {
        keywords: ["website"],
        source: "ckelepel_threads",
        communityIds: ["999999"],
      },
      {
        keywords: ["website"],
        source: "demo",
        communityIds: [ai],
      },
      {
        keywords: ["website"],
        source: "threads",
        communityIds: [ai],
      },
      {
        keywords: ["website"],
        source: "ckelepel_threads",
        communityIds: [ai, tech, "18277495162083069", ai],
      },
    ]) {
      assert.equal(searchSchema.safeParse(candidate).success, false);
    }
  });

  it("accepts and trims an opaque pagination cursor", () => {
    const parsed = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      cursor: " 150 ",
    });
    assert.equal(parsed.cursor, "150");
    assert.equal(
      searchSchema.parse({
        keywords: ["website"],
        source: "demo",
        cursor: "   ",
      }).cursor,
      undefined,
    );
    assert.equal(
      searchSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        cursor: "x".repeat(501),
      }).success,
      false,
    );
  });

  it("rejects unknown filter keys as unsupported filters", () => {
    const parsed = searchSchema.safeParse({
      keywords: ["website"],
      source: "demo",
      minLikes: 100,
    });
    assert.equal(parsed.success, false);
    if (!parsed.success) {
      assert.equal(hasUnsupportedKeys(parsed.error), true);
      assert.match(unsupportedKeysMessage(parsed.error), /minLikes/);
    }
  });

  it("rejects invalid limits, keywords, and date ranges", () => {
    assert.equal(
      searchSchema.safeParse({ keywords: ["a"], source: "demo" }).success,
      false,
    );
    assert.equal(
      searchSchema.safeParse({ keywords: ["website"], source: "demo", limit: 0 })
        .success,
      false,
    );
    assert.equal(
      searchSchema.safeParse({ keywords: ["website"], source: "demo", limit: 500 })
        .success,
      false,
    );
    assert.equal(
      searchSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        dateFrom: "2026-02-30",
      }).success,
      false,
    );
    assert.equal(
      searchSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        dateFrom: "2026-02-02",
        dateTo: "2026-01-01",
      }).success,
      false,
    );
  });

  it("validates lead list source aliases and empty optional fields", () => {
    const parsed = leadListQuerySchema.parse({
      q: "",
      source: "manual_import",
      page: "2",
      limit: "10",
    });
    assert.equal(parsed.q, undefined);
    assert.equal(parsed.source, "manual");
    assert.equal(parsed.page, 2);
    assert.equal(parsed.limit, 10);
  });

  it("allows saving failed or skipped posts without an analysis id", () => {
    assert.deepEqual(saveLeadSchema.parse({ postId: "post-1" }), {
      postId: "post-1",
    });
    assert.deepEqual(
      saveLeadSchema.parse({ postId: "post-1", analysisId: "analysis-1" }),
      { postId: "post-1", analysisId: "analysis-1" },
    );
    assert.equal(saveLeadSchema.safeParse({ postId: "" }).success, false);
  });

  it("allows only safe relative post-auth redirects", () => {
    assert.equal(safeNextPath("/leads/123?tab=notes"), "/leads/123?tab=notes");
    assert.equal(safeNextPath("https://evil.example"), "/dashboard");
    assert.equal(safeNextPath("//evil.example"), "/dashboard");
    assert.equal(safeNextPath("/api/search"), "/dashboard");
    assert.equal(safeNextPath("/login"), "/dashboard");
    assert.equal(safeNextPath("/register"), "/dashboard");
    assert.equal(safeNextPath("/request-demo"), "/dashboard");
  });

  it("validates and normalizes public demo requests", () => {
    const parsed = demoRequestSchema.parse({
      fullName: "  Siti Rahma  ",
      email: "  SITI@Example.com ",
      company: "  Kopi Kita  ",
      message: "  Ingin mencoba lead lokal.  ",
    });
    assert.deepEqual(parsed, {
      fullName: "Siti Rahma",
      email: "siti@example.com",
      company: "Kopi Kita",
      message: "Ingin mencoba lead lokal.",
    });
    assert.deepEqual(
      demoRequestSchema.parse({
        fullName: "Budi",
        email: "budi@example.com",
        company: "   ",
        message: "",
      }),
      {
        fullName: "Budi",
        email: "budi@example.com",
        company: undefined,
        message: undefined,
      },
    );
    assert.equal(
      demoRequestSchema.safeParse({ fullName: "B", email: "bad@example" })
        .success,
      false,
    );
    assert.equal(
      demoRequestSchema.safeParse({
        fullName: "Valid Name",
        email: "valid@example.com",
        role: "admin",
      }).success,
      false,
    );
    assert.equal(
      demoRequestSchema.safeParse({
        fullName: "Valid\r\nBcc: victim@example.com",
        email: "valid@example.com",
      }).success,
      false,
    );
    assert.equal(
      demoRequestSchema.safeParse({
        fullName: "Valid Name",
        email: "valid@example.com",
        company: "Line one\nLine two",
      }).success,
      false,
    );
  });
});

describe("schedule validation", () => {
  it("accepts goal and keywords with safe defaults", () => {
    const parsed = searchScheduleSchema.parse({
      goal: "  Cari customer yang butuh website  ",
      keywords: [" Website ", "website", "web app"],
      source: "ckpelel_threads",
      limit: 50,
    });
    assert.equal(parsed.enabled, false);
    assert.equal(parsed.goal, "Cari customer yang butuh website");
    assert.deepEqual(parsed.keywords, ["Website", "web app"]);
    assert.equal(parsed.source, "ckelepel_threads");
    assert.equal(parsed.language, "all");
    assert.equal(parsed.limit, 50);
    assert.equal(parsed.autoReply, false);
    assert.equal(parsed.maxRepliesPerRun, 3);
  });

  it("accepts keyword-only schedules and validates reply settings", () => {
    const parsed = searchScheduleSchema.parse({
      enabled: true,
      keywords: ["website"],
      source: "demo",
      autoReply: true,
      maxRepliesPerRun: 20,
      language: "id",
    });
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.goal, "");
    assert.equal(parsed.autoReply, true);
    assert.equal(parsed.maxRepliesPerRun, 20);
    assert.equal(parsed.language, "id");
  });

  it("validates owner-selected Threads Communities on schedules", () => {
    const ai = "18399895213044171";
    const parsed = searchScheduleSchema.parse({
      keywords: ["website"],
      source: "ckelepel_threads",
      communityIds: [ai, ai],
    });
    assert.deepEqual(parsed.communityIds, [ai]);
    assert.deepEqual(
      searchScheduleSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
      }).communityIds,
      [],
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "ckelepel_threads",
        communityIds: ["unknown"],
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        communityIds: [ai],
      }).success,
      false,
    );
  });

  it("rejects empty schedules, invalid limits, and extra keys", () => {
    assert.equal(
      searchScheduleSchema.safeParse({ source: "demo" }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        goal: "  ",
        keywords: [],
        source: "demo",
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        goal: "hi",
        source: "demo",
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        limit: 201,
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        limit: 60,
      }).success,
      true,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        limit: 61,
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        maxRepliesPerRun: 21,
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "manual",
      }).success,
      false,
    );
    assert.equal(
      searchScheduleSchema.safeParse({
        keywords: ["website"],
        source: "demo",
        cron: "* * * * *",
      }).success,
      false,
    );
  });
});

describe("scoring and AI output validation", () => {
  it("computes the documented weighted score and priority thresholds", () => {
    assert.equal(
      computeLeadScore({
        intentScore: 100,
        relevanceScore: 100,
        specificityScore: 100,
        opportunityScore: 100,
      }),
      100,
    );
    assert.equal(
      computeLeadScore({
        intentScore: 80,
        relevanceScore: 85,
        specificityScore: 70,
        opportunityScore: 75,
      }),
      79,
    );
    assert.equal(priorityFromScore(75), "High");
    assert.equal(priorityFromScore(50), "Medium");
    assert.equal(priorityFromScore(49), "Low");
  });

  it("accepts a strict, in-range AI analysis object", () => {
    const result = rawAiAnalysisSchema.safeParse(validRawAnalysis());
    assert.equal(result.success, true);
  });

  it("rejects missing fields, extra fields, and scores outside 0-100", () => {
    assert.equal(
      rawAiAnalysisSchema.safeParse(validRawAnalysis({ relevance_score: 101 }))
        .success,
      false,
    );
    assert.equal(
      rawAiAnalysisSchema.safeParse(validRawAnalysis({ intent_score: -1 }))
        .success,
      false,
    );
    assert.equal(
      rawAiAnalysisSchema.safeParse(
        validRawAnalysis({ specificity_score: "not-a-number" }),
      ).success,
      false,
    );
    assert.equal(
      rawAiAnalysisSchema.safeParse(validRawAnalysis({ secret_extra: "x" }))
        .success,
      false,
    );
    const missing = validRawAnalysis();
    delete (missing as Record<string, unknown>).explanation;
    assert.equal(rawAiAnalysisSchema.safeParse(missing).success, false);
  });

  it("normalizes analysis invariants and cleans requirements", () => {
    const raw = rawAiAnalysisSchema.parse(
      validRawAnalysis({
        is_relevant: false,
        category: "Website Development Needed",
        requirements: [" Menu ", "menu", "Booking form"],
      }),
    );
    const normalized = normalizeAiAnalysis(raw);
    assert.equal(normalized.isRelevant, false);
    assert.equal(normalized.classification, "Not Relevant");
    assert.equal(normalized.priority, "Low");
    assert.ok(normalized.score <= 49);
    assert.equal(normalized.suggestedReply, null);
    assert.deepEqual(normalized.requirements, ["Menu", "Booking form"]);
    assert.equal(normalized.postIntent, "needs_service");
    assert.deepEqual(normalized.topics, ["website"]);
  });

  it("never marks a General Business Discussion as relevant", () => {
    const raw = rawAiAnalysisSchema.parse(
      validRawAnalysis({
        is_relevant: true,
        category: "General Business Discussion",
        post_intent: "discussion",
      }),
    );
    const normalized = normalizeAiAnalysis(raw);
    assert.equal(normalized.isRelevant, false);
    assert.equal(normalized.classification, "General Business Discussion");
    assert.equal(normalized.priority, "Low");
    assert.ok(normalized.score <= 49);
    assert.equal(normalized.suggestedReply, null);
    assert.equal(normalized.postIntent, "discussion");
  });
});
