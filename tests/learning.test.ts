import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildLearnedPreferences,
  buildLearningPromptContext,
  buildPlannerLearningContext,
  calibrateAnalysisWithLearning,
  compareLearningTexts,
  computeFeedbackFingerprint,
  deterministicRelevanceCauses,
  emptyLearnedPreferences,
  findSimilarExample,
  isSuppressedByLearning,
  normalizeLearnedPreferences,
  partitionSuppressedPosts,
  scoreLearnedPreferenceText,
} from "@/lib/learning";
import type {
  LeadAnalysisRecord,
  LeadCategory,
  LearnedPreferences,
  LearnedPostExample,
  PostRecord,
  Priority,
} from "@/lib/domain";
import type { FeedbackExampleRecord } from "@/lib/learning";

const NOW = "2026-12-24T10:00:00.000Z";

function makeAnalysis(
  overrides: Partial<LeadAnalysisRecord> = {},
): LeadAnalysisRecord {
  return {
    id: "analysis-1",
    userId: "user-1",
    postId: "post-1",
    isRelevant: true,
    classification: "Website Development Needed",
    intent: "Needs a website",
    businessContext: "A local business needs a website.",
    requirements: ["Home page"],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 70,
    opportunityScore: 75,
    score: 79,
    priority: "High",
    explanation: "The author asks for a website.",
    suggestedReply: "Happy to help!",
    modelProvider: "demo-heuristic",
    modelName: "heuristic",
    promptVersion: "v2.7",
    postIntent: "needs_service",
    topics: ["website", "landing page"],
    feedback: null,
    feedbackUpdatedAt: null,
    createdAt: "2026-12-23T09:00:00.000Z",
    ...overrides,
  };
}

function makePost(
  overrides: Partial<PostRecord> = {},
): PostRecord {
  return {
    id: "post-1",
    userId: "user-1",
    source: "demo",
    externalPostId: "external-1",
    authorIdentifier: "owner",
    content: "I need a website for my business.",
    permalink: null,
    publishedAt: "2026-12-22T09:00:00.000Z",
    retrievedAt: "2026-12-22T10:00:00.000Z",
    createdAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

function feedbackExample(
  overrides: {
    feedback?: "relevant" | "irrelevant";
    feedbackUpdatedAt?: string | null;
    content?: string;
    classification?: LeadCategory;
    topics?: string[];
    id?: string;
    postId?: string;
  } = {},
): FeedbackExampleRecord {
  const analysis = makeAnalysis({
    id: overrides.id ?? "analysis-x",
    postId: overrides.postId ?? "post-x",
    feedback: overrides.feedback ?? "irrelevant",
    feedbackUpdatedAt: overrides.feedbackUpdatedAt ?? NOW,
    classification: overrides.classification ?? "Not Relevant",
    topics: overrides.topics ?? undefined,
  });
  const post = makePost({ id: analysis.postId, content: overrides.content ?? "Some post content." });
  return { analysis, post };
}

describe("computeFeedbackFingerprint", () => {
  it("hashes sorted analysisId:feedback pairs", () => {
    const a = computeFeedbackFingerprint([
      { analysis: { id: "b", feedback: "irrelevant" } },
      { analysis: { id: "a", feedback: "relevant" } },
    ]);
    const b = computeFeedbackFingerprint([
      { analysis: { id: "a", feedback: "relevant" } },
      { analysis: { id: "b", feedback: "irrelevant" } },
    ]);
    assert.equal(a, b);
    assert.equal(a.length, 64);
  });

  it("changes when feedback value changes", () => {
    const before = computeFeedbackFingerprint([
      { analysis: { id: "a", feedback: "relevant" } },
    ]);
    const after = computeFeedbackFingerprint([
      { analysis: { id: "a", feedback: "irrelevant" } },
    ]);
    assert.notEqual(before, after);
  });

  it("skips unlabelled analyses", () => {
    const labelled = computeFeedbackFingerprint([
      { analysis: { id: "a", feedback: "relevant" } },
    ]);
    const unlabelled = computeFeedbackFingerprint([
      { analysis: { id: "a", feedback: null } },
    ]);
    assert.notEqual(labelled, unlabelled);
    assert.notEqual(unlabelled, "");
  });
});

describe("compareLearningTexts", () => {
  it("returns similar for overlapping meaningful tokens", () => {
    const sim = compareLearningTexts(
      "I need a website developer for my landing page",
      "looking for web developer to build website",
    );
    assert.ok(sim.similar);
    assert.ok(sim.sharedTokens >= 2);
  });

  it("does not suppress on a single broad word alone", () => {
    const sim = compareLearningTexts(
      "website redesign needed",
      "website",
    );
    assert.ok(!sim.similar || sim.sharedTokens < 2);
  });

  it("detects bigram-only similarity", () => {
    const sim = compareLearningTexts(
      "web developer needed urgently",
      "need web developer",
    );
    assert.ok(sim.similar || sim.sharedBigrams >= 1);
  });

  it("returns zero for empty input", () => {
    const sim = compareLearningTexts("", "website");
    assert.equal(sim.score, 0);
    assert.equal(sim.similar, false);
  });

  it("does not treat long unrelated ad posts as similar via a single shared bigram", () => {
    const sim = compareLearningTexts(
      "My clinic website delivers modern healthcare portals and booking systems quickly across Jakarta hospitals today, while our business team supports every practice",
      "Butuh website business team untuk bakery saya yang baru buka minggu ini",
    );
    assert.ok(sim.sharedTokens >= 3);
    assert.equal(sim.sharedBigrams, 1);
    assert.equal(sim.similar, false);
  });

  it("does not mark engagement bait or clinic ads as similar to buyer examples", () => {
    const buyer = "Saya butuh website untuk usaha toko kue, ada rekomendasi?";
    const clinicAd =
      "🏥 NEED A WEBSITE FOR YOUR CLINIC OR HEALTHCARE BUSINESS? GET IT LIVE WITHIN JUST 7 DAYS!";
    const tipi = "Tipi tipi tap… which one will you pick? Website atau aplikasi?";
    assert.equal(compareLearningTexts(clinicAd, buyer).similar, false);
    assert.equal(compareLearningTexts(tipi, buyer).similar, false);
  });
});

describe("findSimilarExample / isSuppressedByLearning", () => {
  it("finds the closest similar irrelevant example", () => {
    const examples: LearnedPostExample[] = [
      {
        analysisId: "a1",
        postId: "p1",
        content: "need a web developer for landing page",
        classification: "Not Relevant",
        postIntent: null,
        topics: [],
        requirements: [],
        score: 10,
        feedbackAt: NOW,
      },
      {
        analysisId: "a2",
        postId: "p2",
        content: "coffee shop opening hours today",
        classification: "Not Relevant",
        postIntent: null,
        topics: [],
        requirements: [],
        score: 10,
        feedbackAt: NOW,
      },
    ];
    const match = findSimilarExample(
      "looking for website developer for my landing page",
      examples,
    );
    assert.ok(match);
    assert.equal(match.example.analysisId, "a1");
    assert.ok(match.similarity.similar);
  });

  it("returns null when no example is close enough", () => {
    const examples: LearnedPostExample[] = [
      {
        analysisId: "a1",
        postId: "p1",
        content: "coffee shop opening hours today",
        classification: "Not Relevant",
        postIntent: null,
        topics: [],
        requirements: [],
        score: 10,
        feedbackAt: NOW,
      },
    ];
    const match = findSimilarExample(
      "looking for website developer for my landing page",
      examples,
    );
    assert.equal(match, null);
  });

  it("suppression returns false with no preferences", () => {
    assert.equal(isSuppressedByLearning("anything", null), false);
    assert.equal(isSuppressedByLearning("anything", undefined), false);
  });

  it("suppression returns true for content similar to an irrelevant example", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.irrelevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need a web developer for landing page",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 10,
      feedbackAt: NOW,
    });
    assert.ok(
      isSuppressedByLearning(
        "looking for website developer for my landing page",
        preferences,
      ),
    );
    assert.equal(
      isSuppressedByLearning("coffee shop opening hours today", preferences),
      false,
    );
  });
});

describe("partitionSuppressedPosts", () => {
  it("splits allowed and suppressed posts", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.irrelevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need a web developer for landing page",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 10,
      feedbackAt: NOW,
    });

    const posts = [
      { content: "looking for website developer for my landing page" },
      { content: "coffee shop opening hours today" },
    ];
    const { allowed, suppressed } = partitionSuppressedPosts(
      posts,
      preferences,
    );
    assert.equal(allowed.length, 1);
    assert.equal(suppressed.length, 1);
    assert.equal(allowed[0].content, posts[1].content);
    assert.equal(suppressed[0].content, posts[0].content);
  });

  it("returns all allowed when no preferences", () => {
    const posts = [{ content: "anything" }, { content: "something else" }];
    const { allowed, suppressed } = partitionSuppressedPosts(posts, null);
    assert.equal(allowed.length, 2);
    assert.equal(suppressed.length, 0);
  });
});

describe("buildLearnedPreferences", () => {
  it("builds relevant and irrelevant examples from feedback records", () => {
    const records: FeedbackExampleRecord[] = [
      feedbackExample({ feedback: "relevant", content: "need website developer", classification: "Website Development Needed" }),
      feedbackExample({ feedback: "irrelevant", content: "coffee shop hours", classification: "Not Relevant" }),
    ];
    const prefs = buildLearnedPreferences(records);
    assert.equal(prefs.relevantCount, 1);
    assert.equal(prefs.irrelevantCount, 1);
    assert.equal(prefs.relevantExamples.length, 1);
    assert.equal(prefs.irrelevantExamples.length, 1);
    assert.ok(prefs.relevantExamples[0].content.includes("website"));
    assert.ok(prefs.irrelevantExamples[0].content.includes("coffee"));
  });

  it("caps examples per class at MAX_LEARNED_EXAMPLES_PER_CLASS", () => {
    const records: FeedbackExampleRecord[] = [];
    for (let i = 0; i < 30; i += 1) {
      records.push(
        feedbackExample({
          feedback: "irrelevant",
          id: `irr-${i}`,
          postId: `post-irr-${i}`,
          content: `irrelevant example ${i} about coffee shop`,
          classification: "Not Relevant",
        }),
      );
    }
    const prefs = buildLearnedPreferences(records);
    assert.equal(prefs.irrelevantExamples.length, 25);
  });

  it("removes conflicting keywords and topics between classes", () => {
    const records: FeedbackExampleRecord[] = [
      feedbackExample({
        feedback: "relevant",
        content: "need website developer for landing page",
        classification: "Website Development Needed",
        topics: ["website"],
      }),
      feedbackExample({
        feedback: "irrelevant",
        content: "website is too expensive for my budget",
        classification: "Not Relevant",
        topics: ["website"],
      }),
    ];
    const prefs = buildLearnedPreferences(records);
    assert.ok(!prefs.preferredKeywords.includes("website"));
    assert.ok(!prefs.suppressedKeywords.includes("website"));
  });

  it("handles empty records", () => {
    const prefs = buildLearnedPreferences([]);
    assert.equal(prefs.relevantCount, 0);
    assert.equal(prefs.irrelevantCount, 0);
    assert.deepEqual(prefs.relevantExamples, []);
    assert.deepEqual(prefs.irrelevantExamples, []);
    assert.deepEqual(prefs.relevanceCauses, []);
  });

  it("derives deterministic relevance causes from relevant feedback", () => {
    const records: FeedbackExampleRecord[] = [
      feedbackExample({
        feedback: "relevant",
        content:
          "Butuh aplikasi kasir custom dengan QRIS dan stok untuk toko saya. Budget 5 juta.",
        classification: "Website Development Needed",
        topics: ["inventory app"],
      }),
    ];
    const prefs = buildLearnedPreferences(records);
    assert.ok(prefs.relevanceCauses.length > 0);
    assert.ok(
      prefs.relevanceCauses.some((cause) => /kasir|QRIS/i.test(cause)),
      `expected cause from relevant post, got ${JSON.stringify(prefs.relevanceCauses)}`,
    );
    assert.deepEqual(
      deterministicRelevanceCauses(prefs.relevantExamples, prefs.preferredKeywords),
      prefs.relevanceCauses,
    );
  });

  it("falls back to the first relevant excerpt when no cue matches", () => {
    const example: LearnedPostExample = {
      analysisId: "a1",
      postId: "p1",
      content: "Tampilan halaman profil usaha kami masih sederhana.",
      classification: "Website Development Needed",
      postIntent: "needs_service",
      topics: [],
      requirements: [],
      score: 70,
      feedbackAt: NOW,
    };
    const causes = deterministicRelevanceCauses([example], []);
    assert.deepEqual(causes, [example.content]);
  });
});

describe("learned preference prompt contexts and candidate scoring", () => {
  it("includes relevance causes in the analysis calibration prompt", () => {
    const preferences = emptyLearnedPreferences();
    preferences.relevanceCauses = ["Butuh aplikasi kasir dengan QRIS"];
    preferences.relevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "Butuh aplikasi kasir untuk toko saya.",
      classification: "Website Development Needed",
      postIntent: "needs_service",
      topics: ["inventory app"],
      requirements: ["Kasir"],
      score: 80,
      feedbackAt: NOW,
    });
    const context = buildLearningPromptContext(preferences);
    assert.ok(context);
    assert.match(context, /\[FEEDBACK_EXAMPLES_START\]/);
    assert.match(context, /Butuh aplikasi kasir dengan QRIS/);
    assert.match(context, /Posts the user marked relevant:/);
    assert.match(context, /\[FEEDBACK_EXAMPLES_END\]/);
  });

  it("builds a bounded, marker-wrapped planner preference context", () => {
    const preferences = emptyLearnedPreferences();
    preferences.preferredKeywords = ["kasir", "qris"];
    preferences.preferredTopics = ["inventory app"];
    preferences.suppressedKeywords = ["promo"];
    preferences.suppressedTopics = ["jasa pembuatan"];
    preferences.relevanceCauses = ["Butuh aplikasi kasir dengan QRIS"];
    const context = buildPlannerLearningContext(preferences);
    assert.ok(context);
    assert.match(context, /\[LEARNED_PREFERENCES_START\]/);
    assert.match(context, /Preferred keywords: kasir, qris/);
    assert.match(context, /Preferred topics\/phrases: inventory app/);
    assert.match(context, /Keywords to avoid emphasizing: promo/);
    assert.match(context, /Topics\/phrases to avoid emphasizing: jasa pembuatan/);
    assert.match(context, /Concrete signals from relevant feedback:/);
    assert.match(context, /\[LEARNED_PREFERENCES_END\]/);
    assert.equal(buildPlannerLearningContext(emptyLearnedPreferences()), null);
  });

  it("boosts preferred signals, demotes suppressed signals, and stays bounded", () => {
    const preferences = emptyLearnedPreferences();
    preferences.preferredKeywords = ["kasir"];
    preferences.preferredTopics = ["inventory app"];
    preferences.relevanceCauses = ["Butuh aplikasi kasir dengan QRIS"];
    preferences.suppressedKeywords = ["promo"];
    preferences.suppressedTopics = ["jasa pembuatan"];
    const relevant = scoreLearnedPreferenceText(
      "Butuh aplikasi kasir dengan QRIS untuk toko",
      preferences,
    );
    const neutral = scoreLearnedPreferenceText(
      "Butuh website untuk usaha katering",
      preferences,
    );
    const suppressed = scoreLearnedPreferenceText(
      "Promo jasa pembuatan website murah",
      preferences,
    );
    assert.ok(relevant > neutral);
    assert.ok(neutral > suppressed);
    assert.ok(relevant <= 24 && suppressed >= -24);
    assert.equal(scoreLearnedPreferenceText("anything", null), 0);
  });

  it("matches learned signals across punctuation boundaries", () => {
    const preferences = emptyLearnedPreferences();
    preferences.preferredTopics = ["aplikasi kasir"];
    preferences.suppressedTopics = ["jasa pembuatan"];
    const preferred = scoreLearnedPreferenceText(
      "Butuh aplikasi kasir? Langsung hubungi saya!",
      preferences,
    );
    const suppressed = scoreLearnedPreferenceText(
      "Promo! Jasa pembuatan website murah.",
      preferences,
    );
    assert.ok(preferred >= 5, `expected preferred signal hit, got ${preferred}`);
    assert.ok(
      suppressed <= -4,
      `expected suppressed signal hit, got ${suppressed}`,
    );
  });
});

describe("calibrateAnalysisWithLearning", () => {
  const baseAnalysis = {
    isRelevant: true,
    classification: "Website Development Needed" as LeadCategory,
    postIntent: "needs_service" as const,
    topics: ["website"] as string[],
    businessContext: "A business needs a website.",
    requirements: ["Home page"] as string[],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 70,
    opportunityScore: 75,
    score: 79,
    priority: "High" as const,
    explanation: "The author asks for a website.",
    suggestedReply: "Happy to help!",
  };

  it("returns unchanged when no preferences", () => {
    const out = calibrateAnalysisWithLearning(
      baseAnalysis,
      "any content",
      null,
    );
    assert.equal(out, baseAnalysis);
  });

  it("suppresses analysis similar to an irrelevant example", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.irrelevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need website developer for landing page",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 10,
      feedbackAt: NOW,
    });
    const out = calibrateAnalysisWithLearning(
      baseAnalysis,
      "looking for website developer for landing page",
      preferences,
    );
    assert.equal(out.isRelevant, false);
    assert.equal(out.classification, "Not Relevant");
    assert.equal(out.suggestedReply, null);
    assert.ok(out.explanation.includes("not relevant"));
  });

  it("does not re-suppress an already-not-relevant analysis", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.irrelevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need website developer for landing page",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 10,
      feedbackAt: NOW,
    });
    const notRelevant = { ...baseAnalysis, isRelevant: false, classification: "Not Relevant" as LeadCategory, suggestedReply: null };
    const out = calibrateAnalysisWithLearning(
      notRelevant,
      "looking for website developer for landing page",
      preferences,
    );
    assert.equal(out, notRelevant);
  });

  it("boosts a relevant analysis similar to a relevant example", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.relevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need website developer for landing page",
      classification: "Website Development Needed",
      postIntent: "needs_service",
      topics: ["website"],
      requirements: ["Home page"],
      score: 80,
      feedbackAt: NOW,
    });
    const out = calibrateAnalysisWithLearning(
      baseAnalysis,
      "looking for website developer for landing page",
      preferences,
    );
    assert.ok(out.relevanceScore >= baseAnalysis.relevanceScore);
    assert.ok(out.score >= baseAnalysis.score);
    assert.equal(out.priority, "High");
  });

  it("recovers a near-miss analysis similar to a relevant example", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.relevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need website developer for landing page",
      classification: "Website Development Needed",
      postIntent: "needs_service",
      topics: ["website"],
      requirements: ["Home page"],
      score: 80,
      feedbackAt: NOW,
    });
    const nearMiss = {
      ...baseAnalysis,
      isRelevant: false,
      classification: "General Business Discussion" as LeadCategory,
      relevanceScore: 40,
      opportunityScore: 30,
      score: 40,
      priority: "Low" as Priority,
    };
    const out = calibrateAnalysisWithLearning(
      nearMiss,
      "looking for website developer for landing page",
      preferences,
    );
    assert.equal(out.isRelevant, true);
    assert.equal(out.classification, "Website Development Needed");
    assert.ok(out.score >= 52);
  });

  it("does not positively calibrate posts caught by non-buyer guards", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.relevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content:
        "NEED A WEBSITE FOR YOUR CLINIC OR HEALTHCARE BUSINESS? GET IT LIVE WITHIN JUST 7 DAYS!",
      classification: "Website Development Needed",
      postIntent: "needs_service",
      topics: ["website"],
      requirements: ["Home page"],
      score: 90,
      feedbackAt: NOW,
    });
    const nearMiss = {
      ...baseAnalysis,
      isRelevant: false,
      classification: "General Business Discussion" as LeadCategory,
      relevanceScore: 40,
      opportunityScore: 30,
      score: 40,
      priority: "Low" as Priority,
    };
    const out = calibrateAnalysisWithLearning(
      nearMiss,
      "NEED A WEBSITE FOR YOUR CLINIC OR HEALTHCARE BUSINESS? GET IT LIVE WITHIN JUST 7 DAYS!",
      preferences,
    );
    assert.equal(out, nearMiss);
    assert.equal(out.isRelevant, false);
  });

  it("does not recover from a Not Relevant relevant example", () => {
    const preferences: LearnedPreferences = emptyLearnedPreferences();
    preferences.relevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "website is too expensive",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 20,
      feedbackAt: NOW,
    });
    const nearMiss = {
      ...baseAnalysis,
      isRelevant: false,
      classification: "General Business Discussion" as LeadCategory,
      relevanceScore: 40,
    };
    const out = calibrateAnalysisWithLearning(
      nearMiss,
      "website is too expensive for my budget",
      preferences,
    );
    assert.equal(out, nearMiss);
  });
});

describe("normalizeLearnedPreferences / emptyLearnedPreferences", () => {
  it("returns empty preferences for invalid input", () => {
    assert.deepEqual(normalizeLearnedPreferences(null), emptyLearnedPreferences());
    assert.deepEqual(normalizeLearnedPreferences(undefined), emptyLearnedPreferences());
    assert.deepEqual(normalizeLearnedPreferences("bad"), emptyLearnedPreferences());
  });

  it("sanitizes stored preferences", () => {
    const raw = {
      version: 1,
      relevantCount: -5,
      irrelevantCount: 10,
      relevantExamples: [
        {
          analysisId: "a1",
          postId: "p1",
          content: "  need website developer  ",
          classification: "Website Development Needed",
          postIntent: "needs_service",
          topics: ["website", "website"],
          requirements: ["Home page"],
          score: 150,
          feedbackAt: NOW,
        },
        { analysisId: "a2", postId: "p2", content: "bad", classification: "Not a Category" },
      ],
      preferredKeywords: ["website", "website", "", "a"],
      preferredCategories: ["Website Development Needed", "Invalid Category"],
      relevanceCauses: [
        "  Butuh aplikasi kasir  ",
        "butuh APLIKASI kasir",
        "",
        "x".repeat(300),
        ...Array.from({ length: 12 }, (_, index) => `cause ${index}`),
      ],
    };
    const prefs = normalizeLearnedPreferences(raw);
    assert.equal(prefs.relevantCount, 0);
    assert.equal(prefs.irrelevantCount, 10);
    assert.equal(prefs.relevantExamples.length, 1);
    assert.equal(prefs.relevantExamples[0].content, "need website developer");
    assert.equal(prefs.relevantExamples[0].score, 100);
    assert.equal(prefs.relevantExamples[0].topics.length, 1);
    assert.equal(prefs.preferredKeywords.length, 2);
    assert.equal(prefs.preferredKeywords[0], "website");
    assert.equal(prefs.preferredKeywords[1], "a");
    assert.deepEqual(prefs.preferredCategories, ["Website Development Needed"]);
    assert.equal(prefs.relevanceCauses[0], "Butuh aplikasi kasir");
    assert.equal(prefs.relevanceCauses.length, 8);
    assert.ok(
      prefs.relevanceCauses.every((cause) => cause.length <= 200),
      "causes are bounded",
    );
  });

  it("normalizes old profiles without relevanceCauses to an empty list", () => {
    const prefs = normalizeLearnedPreferences({
      version: 1,
      relevantCount: 2,
      preferredKeywords: ["website"],
    });
    assert.deepEqual(prefs.relevanceCauses, []);
  });
});
