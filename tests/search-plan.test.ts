import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { analyzeHeuristic, prefilterNonRelevant } from "@/lib/ai/heuristic";
import { planSearch } from "@/lib/ai/planner";
import type {
  LeadAnalysisRecord,
  SearchPlanCriteria,
  SearchResultItem,
} from "@/lib/domain";
import {
  filterSearchResultsByCriteria,
  hasIndonesianQuery,
  inferPostIntent,
  matchesSearchItemCriteria,
  normalizeRawSearchPlan,
  planSearchWithRules,
} from "@/lib/search-plan";

function makeAnalysis(
  overrides: Partial<LeadAnalysisRecord> = {},
): LeadAnalysisRecord {
  return {
    id: "analysis-1",
    postId: "post-1",
    userId: "user-1",
    isRelevant: true,
    classification: "Website Development Needed",
    postIntent: "needs_service",
    topics: ["website"],
    intent: "Needs a website",
    businessContext: null,
    requirements: [],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 70,
    opportunityScore: 75,
    score: 79,
    priority: "High",
    explanation: "The author needs a website.",
    suggestedReply: null,
    modelProvider: "test",
    modelName: null,
    promptVersion: "v2.6",
    feedback: null,
    createdAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

function makeItem(options: {
  content: string;
  analysis?: LeadAnalysisRecord | null;
  status?: SearchResultItem["analysisStatus"];
}): SearchResultItem {
  return {
    post: {
      id: `post-${options.content.slice(0, 8)}`,
      userId: "user-1",
      source: "threads",
      externalPostId: `ext-${options.content.slice(0, 8)}`,
      authorIdentifier: "author",
      content: options.content,
      permalink: null,
      publishedAt: null,
      retrievedAt: null,
      createdAt: "2026-12-24T00:00:00.000Z",
    },
    analysis: options.analysis ?? null,
    analysisError: null,
    analysisErrorCode: null,
    analysisStatus: options.status ?? (options.analysis ? "completed" : "pending"),
    analysisAttempts: 0,
    leadId: null,
  };
}

const buyerCriteria: SearchPlanCriteria = {
  intents: ["needs_service"],
  includeKeywords: ["website", "web developer"],
  excludeKeywords: ["lowongan"],
  relevantOnly: false,
};

describe("goal search planner", () => {
  it("turns a buyer goal into effective queries and criteria", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 5,
    });
    assert.equal(plan.source, "rules");
    assert.equal(plan.queries.length, 5);
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("bikinin website"));
    assert.ok(plan.queries.includes("webapp"));
    assert.ok(plan.queries.includes("need a web app"));
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.ok(plan.criteria.includeKeywords.includes("website"));
    assert.ok(plan.criteria.includeKeywords.includes("webapp"));
    assert.ok(plan.criteria.excludeKeywords.includes("lowongan"));
    assert.match(plan.summary, /website/i);
  });

  it("plans Indonesian and English queries and bilingual topic criteria", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 5,
    });
    const indonesian = plan.queries.filter(hasIndonesianQuery);
    const english = plan.queries.filter((query) => !hasIndonesianQuery(query));
    assert.ok(indonesian.length >= 2);
    assert.ok(english.length >= 2);
    assert.ok(plan.queries.includes("bikinin website"));
    assert.ok(plan.queries.includes("webapp"));
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("need a web app"));
    assert.ok(plan.criteria.includeKeywords.includes("website"));
    assert.ok(plan.criteria.includeKeywords.includes("situs"));
    assert.ok(plan.criteria.includeKeywords.includes("toko online"));
  });

  it("plans effective buyer queries for a systems-or-website goal", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari orang yang sedang butuh dibuatkan sebuah sistem atau website",
      maxQueries: 5,
    });
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.ok(plan.queries.includes("bikinin website"));
    assert.ok(plan.queries.includes("webapp"));
    assert.ok(plan.queries.includes("e-commerce"));
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("need a web app"));
    assert.ok(plan.criteria.includeKeywords.includes("sistem"));
    assert.ok(plan.criteria.includeKeywords.includes("aplikasi"));
    assert.ok(plan.criteria.includeKeywords.includes("webapp"));
  });

  it("restricts rules queries to the selected post language", () => {
    const goal = "saya ingin mencari orang yang butuh website";
    const indonesian = planSearchWithRules({
      goal,
      maxQueries: 5,
      language: "id",
    });
    assert.deepEqual(indonesian.queries, [
      "bikinin website",
      "webapp",
      "e-commerce",
      "jasa bikin website",
      "jasa website",
    ]);
    assert.ok(indonesian.queries.every(hasIndonesianQuery));

    const english = planSearchWithRules({
      goal,
      maxQueries: 5,
      language: "en",
    });
    assert.deepEqual(english.queries, [
      "need a website",
      "need a web app",
      "looking for web developer",
      "need a web developer",
      "web developer",
    ]);
    assert.ok(english.queries.every((query) => !hasIndonesianQuery(query)));
  });

  it("translates Indonesian topic goals for English queries", () => {
    const plan = planSearchWithRules({
      goal: "cari orang yang butuh jasa desain logo untuk cafe",
      maxQueries: 5,
    });
    assert.ok(
      plan.queries.some((query) => /need .*logo design|looking for .*logo design/i.test(query)),
    );
    assert.ok(
      plan.criteria.includeKeywords.some((keyword) => /logo design/i.test(keyword)),
    );
    assert.ok(plan.criteria.includeKeywords.includes("desain"));
  });

  it("turns a hiring goal into job queries and intent", () => {
    const plan = planSearchWithRules({
      goal: "cari info loker web developer",
      maxQueries: 5,
    });
    assert.deepEqual(plan.criteria.intents, ["hiring"]);
    assert.ok(plan.queries.includes("lowongan web developer"));
    assert.ok(plan.queries.includes("loker web developer"));
    assert.deepEqual(plan.criteria.excludeKeywords, []);
    assert.match(plan.summary, /hiring/i);
  });

  it("handles an arbitrary topic beyond website and jobs", () => {
    const plan = planSearchWithRules({
      goal: "cari orang yang butuh jasa desain logo untuk cafe",
      maxQueries: 5,
    });
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.ok(plan.queries.some((query) => /desain/i.test(query)));
    assert.ok(plan.criteria.includeKeywords.some((word) => /logo/i.test(word)));
  });

  it("keeps user topic keywords in the leading queries", () => {
    const plan = planSearchWithRules({
      goal: "cari customer yang butuh jasa",
      keywords: ["website"],
      maxQueries: 3,
    });
    assert.equal(plan.queries[0], "website");
    assert.equal(plan.queries.length, 3);
  });

  it("generates an expanded query pool and caps default goal plans at ten variations", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
    });
    assert.equal(plan.queries.length, 10);
    assert.equal(new Set(plan.queries).size, 10);
    assert.ok(plan.queries.some(hasIndonesianQuery));
    assert.ok(plan.queries.some((query) => !hasIndonesianQuery(query)));
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("bikinin website"));
  });

  it("rotates scheduled query choices deterministically by hour seed", () => {
    const base = {
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
    };
    const first = planSearchWithRules({ ...base, rotationSeed: 100 });
    const repeat = planSearchWithRules({ ...base, rotationSeed: 100 });
    const next = planSearchWithRules({ ...base, rotationSeed: 101 });
    assert.deepEqual(first.queries, repeat.queries);
    assert.notDeepEqual(first.queries, next.queries);
    assert.equal(first.queries.length, 10);
    assert.equal(next.queries.length, 10);
    assert.ok(first.queries.some(hasIndonesianQuery));
    assert.ok(first.queries.some((query) => !hasIndonesianQuery(query)));

    const indonesianA = planSearchWithRules({
      goal: "saya ingin mencari orang yang butuh website",
      maxQueries: 5,
      language: "id",
      rotationSeed: 10,
    });
    const indonesianB = planSearchWithRules({
      goal: "saya ingin mencari orang yang butuh website",
      maxQueries: 5,
      language: "id",
      rotationSeed: 11,
    });
    assert.ok(indonesianA.queries.every(hasIndonesianQuery));
    assert.ok(indonesianB.queries.every(hasIndonesianQuery));
    assert.notDeepEqual(indonesianA.queries, indonesianB.queries);
  });

  it("covers expanded Indonesian and English intent and topic synonyms", () => {
    const websitePlan = planSearchWithRules({
      goal: "cari pemilik toko kue yang butuh aplikasi mobile dan website",
      maxQueries: 10,
    });
    assert.ok(websitePlan.criteria.includeKeywords.includes("aplikasi mobile"));
    assert.ok(websitePlan.criteria.includeKeywords.includes("mobile app"));
    assert.ok(websitePlan.queries.some((query) => /website/i.test(query)));
    assert.ok(websitePlan.queries.some((query) => !hasIndonesianQuery(query)));

    const topicPlan = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 10,
    });
    assert.ok(topicPlan.criteria.includeKeywords.includes("toko kue"));
    assert.ok(topicPlan.criteria.includeKeywords.includes("cake"));
    assert.ok(topicPlan.criteria.includeKeywords.includes("bakery"));
    assert.ok(topicPlan.criteria.includeKeywords.includes("store"));
  });

  it("normalizes and caps AI planner output", () => {
    const plan = normalizeRawSearchPlan(
      {
        summary: "Homeowners who need a website.",
        queries: [
          "need a website",
          "looking for web developer",
          "jasa website",
          "hire web developer",
          "bikin website",
          "extra query",
        ],
        criteria: {
          intents: ["needs_service", "not_an_intent"],
          include_keywords: ["website", " Website "],
          exclude_keywords: ["lowongan"],
          relevant_only: true,
        },
      },
      { maxQueries: 4 },
    );
    assert.ok(plan);
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 4);
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.deepEqual(plan.criteria.includeKeywords, ["website"]);
    assert.equal(plan.criteria.relevantOnly, true);
  });

  it("rejects an AI plan without usable queries", () => {
    assert.equal(
      normalizeRawSearchPlan({ queries: [] }, { maxQueries: 5 }),
      null,
    );
  });
});

describe("goal criteria matching", () => {
  it("matches completed analyses by intent and topic keywords", () => {
    const matching = makeItem({
      content: "Butuh jasa bikin website untuk toko kue",
      analysis: makeAnalysis({ postIntent: "needs_service" }),
    });
    const jobPost = makeItem({
      content: "Lowongan web developer, kirim CV",
      analysis: makeAnalysis({
        classification: "Looking for Web Developer",
        postIntent: "hiring",
      }),
    });
    const discussion = makeItem({
      content: "Diskusi: apakah bisnis kecil butuh website?",
      analysis: makeAnalysis({
        classification: "General Business Discussion",
        postIntent: "discussion",
        isRelevant: false,
      }),
    });
    const offering = makeItem({
      content: "Jasa pembuatan website profesional, open commission",
      analysis: makeAnalysis({ postIntent: "offering_service" }),
    });

    assert.equal(matchesSearchItemCriteria(matching, buyerCriteria), true);
    assert.equal(matchesSearchItemCriteria(jobPost, buyerCriteria), false);
    assert.equal(matchesSearchItemCriteria(discussion, buyerCriteria), false);
    assert.equal(matchesSearchItemCriteria(offering, buyerCriteria), false);
  });

  it("keeps pending and failed posts visible but drops skipped ones", () => {
    const pending = makeItem({ content: "Need a website", status: "pending" });
    const running = makeItem({ content: "Need a website", status: "running" });
    const failed = makeItem({ content: "Need a website", status: "failed" });
    const skipped = makeItem({ content: "Need a website", status: "skipped" });

    const filtered = filterSearchResultsByCriteria(
      [pending, running, failed, skipped],
      buyerCriteria,
    );
    assert.deepEqual(
      filtered.map((item) => item.analysisStatus),
      ["pending", "running", "failed"],
    );
  });

  it("infers intent for analyses created before post_intent existed", () => {
    assert.equal(
      inferPostIntent(
        {
          postIntent: null,
          classification: "Website Development Needed",
          isRelevant: true,
        },
        "Need a website for my bakery",
      ),
      "needs_service",
    );
    assert.equal(
      inferPostIntent(
        {
          postIntent: null,
          classification: "General Business Discussion",
          isRelevant: false,
        },
        "Website price discussion",
      ),
      "discussion",
    );
    assert.equal(
      inferPostIntent(
        {
          postIntent: null,
          classification: "Looking for Web Developer",
          isRelevant: true,
        },
        "We are hiring a web developer, kirim CV",
      ),
      "hiring",
    );
    assert.equal(
      inferPostIntent(
        {
          postIntent: null,
          classification: "Not Relevant",
          isRelevant: false,
        },
        "Open commission untuk jasa pembuatan website",
      ),
      "offering_service",
    );
  });
});

describe("heuristic universal intent signals", () => {
  it("labels service requests, offerings, hiring, and discussion beyond websites", () => {
    assert.equal(
      analyzeHeuristic({
        content: "Butuh jasa desain logo untuk cafe saya, ada rekomendasi?",
      }).postIntent,
      "needs_service",
    );
    assert.equal(
      analyzeHeuristic({
        content: "Kami menyediakan jasa desain logo, open commission",
      }).postIntent,
      "offering_service",
    );
    assert.equal(
      analyzeHeuristic({
        content: "Lowongan desain grafis untuk studio, kirim CV",
      }).postIntent,
      "hiring",
    );
    assert.equal(
      analyzeHeuristic({
        content: "Diskusi: apakah bisnis kecil butuh website?",
      }).postIntent,
      "discussion",
    );
    assert.equal(
      analyzeHeuristic({
        content: "Butuh jasa pembuatan website untuk toko kue",
      }).postIntent,
      "needs_service",
    );
  });

  it("recognizes Indonesian buyer posts and replies in Indonesian", () => {
    const analysis = analyzeHeuristic({
      content:
        "Butuh jasa pembuatan website untuk toko kue rumahan. Budget 5 juta, target bulan depan.",
      authorIdentifier: "dapur.melati",
    });
    assert.equal(analysis.classification, "Website Development Needed");
    assert.equal(analysis.postIntent, "needs_service");
    assert.ok(analysis.isRelevant);
    assert.ok(analysis.topics.includes("website"));
    assert.match(analysis.suggestedReply ?? "", /^Halo @dapur\.melati,/);
    assert.ok(analysis.requirements.some((item) => /juta/i.test(item)));

    const store = analyzeHeuristic({
      content:
        "Toko online saya mulai ramai, saya mau buka website toko online dengan katalog produk dan payment gateway.",
    });
    assert.equal(store.classification, "E-commerce Website Needed");
    assert.ok(store.topics.includes("ecommerce"));

    const app = analyzeHeuristic({
      content:
        "Butuh sistem kasir dan inventaris untuk 4 cabang, budget sudah disetujui.",
    });
    assert.equal(app.classification, "Web Application Needed");
    assert.ok(app.topics.includes("web app"));
  });

  it("detects buyer posts asking for a webapp or an e-commerce website", () => {
    const webapp = analyzeHeuristic({
      content:
        "Halo temen2 app develope, untuk jadi aplikasi atau webapp ini kira2 butuh budget brpa ya ?? Please jangan kirim kelas pembuat aplikasi atau apapun itu, aku cuma butuh jasa yg bisa buat sesuai dengan contoh dan request yg aku minta",
      authorIdentifier: "ahaimaii",
    });
    assert.equal(webapp.classification, "Web Application Needed");
    assert.equal(webapp.postIntent, "needs_service");
    assert.equal(webapp.isRelevant, true);
    assert.ok(webapp.topics.includes("web app"));

    const store = analyzeHeuristic({
      content:
        "Ada yang bisa bikinin website toko online (e-commerce) seperti gambar dibawah ini? Pengennya ada katalog varian + ukuran, opsi pembayaran, keranjang & checkout sendiri, plus pop-up promo/ulasan. Buat yang biasa ngerjain (agency/freelancer), boleh spill portofolio, estimasi waktu, dan range budget-nya di reply or dm ya. Terimakasih",
      authorIdentifier: "adha.dara",
    });
    assert.equal(store.classification, "E-commerce Website Needed");
    assert.equal(store.postIntent, "needs_service");
    assert.equal(store.isRelevant, true);
  });

  it("detects a systems-or-website request as a web app buyer lead", () => {
    const analysis = analyzeHeuristic({
      content:
        "Butuh dibuatkan sebuah sistem atau website untuk usaha saya, ada yang bisa bantu?",
    });
    assert.equal(analysis.classification, "Web Application Needed");
    assert.equal(analysis.postIntent, "needs_service");
    assert.equal(analysis.isRelevant, true);
  });
});

describe("AI planner with Groq fallback", () => {
  const originalKey = process.env.GROQ_API_KEY;
  const originalFallbackModels = process.env.GROQ_FALLBACK_MODELS;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
    if (originalFallbackModels === undefined) {
      delete process.env.GROQ_FALLBACK_MODELS;
    } else {
      process.env.GROQ_FALLBACK_MODELS = originalFallbackModels;
    }
    globalThis.fetch = originalFetch;
  });

  it("uses the Groq planner when it returns a valid plan", async () => {
    process.env.GROQ_API_KEY = "test-key";
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Authors looking for a logo designer.",
                  queries: [
                    "need logo designer",
                    "jasa desain logo",
                    "butuh desain logo",
                    "logo designer hiring",
                    "extra query",
                  ],
                  criteria: {
                    intents: ["needs_service"],
                    include_keywords: ["logo", "desain"],
                    exclude_keywords: ["lowongan"],
                    relevant_only: false,
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const plan = await planSearch(
      {
        goal: "cari orang yang butuh jasa desain logo",
        maxQueries: 4,
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(calls, 1);
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 4);
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.deepEqual(plan.criteria.includeKeywords, ["logo", "desain"]);
  });

  it("accepts up to ten AI-planned query variations", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const queries = [
      "need a website",
      "looking for web developer",
      "need a web app",
      "website developer needed",
      "need website for business",
      "bikinin website",
      "butuh website",
      "jasa bikin website",
      "jasa pembuatan website",
      "buat website",
    ];
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Buyers who need a website.",
                  queries,
                  criteria: {
                    intents: ["needs_service"],
                    include_keywords: ["website"],
                    exclude_keywords: [],
                    relevant_only: false,
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const plan = await planSearch(
      { goal: "saya ingin mencari customer yang butuh website", maxQueries: 10 },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 10);
    assert.ok(plan.queries.some(hasIndonesianQuery));
    assert.ok(plan.queries.some((query) => !hasIndonesianQuery(query)));
  });

  it("balances English-only Groq plans with Indonesian queries and criteria", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Buyers who need a website.",
                  queries: [
                    "need a website",
                    "looking for web developer",
                    "hire web developer",
                    "website builder for business",
                    "web design agency",
                  ],
                  criteria: {
                    intents: ["needs_service"],
                    include_keywords: ["website", "web developer"],
                    exclude_keywords: [],
                    relevant_only: false,
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const plan = await planSearch(
      {
        goal: "saya ingin mencari customer yang butuh website",
        maxQueries: 5,
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 5);
    assert.ok(plan.queries.some(hasIndonesianQuery));
    assert.ok(plan.queries.some((query) => !hasIndonesianQuery(query)));
    assert.ok(plan.criteria.includeKeywords.includes("website"));
    assert.ok(plan.criteria.includeKeywords.includes("situs"));
  });

  it("enforces the selected post language on AI planner output", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Buyers who need a website.",
                  queries: [
                    "need a website",
                    "need a web app",
                    "looking for web developer",
                    "jasa bikin website",
                  ],
                  criteria: {
                    intents: ["needs_service"],
                    include_keywords: ["website"],
                    exclude_keywords: [],
                    relevant_only: false,
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const english = await planSearch(
      {
        goal: "saya ingin mencari customer yang butuh website",
        maxQueries: 4,
        language: "en",
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(english.source, "ai");
    assert.equal(english.queries.length, 4);
    assert.ok(english.queries.every((query) => !hasIndonesianQuery(query)));
    assert.ok(!english.queries.includes("jasa bikin website"));

    const indonesian = await planSearch(
      {
        goal: "saya ingin mencari customer yang butuh website",
        maxQueries: 4,
        language: "id",
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(indonesian.source, "ai");
    assert.equal(indonesian.queries.length, 4);
    assert.ok(indonesian.queries.every(hasIndonesianQuery));
    assert.ok(indonesian.queries.includes("jasa bikin website"));
    assert.ok(indonesian.queries.includes("bikinin website"));
  });

  it("falls back to the rules planner when Groq fails", async () => {
    process.env.GROQ_API_KEY = "test-key";
    process.env.GROQ_FALLBACK_MODELS = "";
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ error: { message: "provider unavailable" } }),
        { status: 503 },
      );
    };
    const plan = await planSearch(
      { goal: "cari info loker web developer", maxQueries: 5 },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(calls, 1);
    assert.equal(plan.source, "rules");
    assert.deepEqual(plan.criteria.intents, ["hiring"]);
  });

  it("uses the rules planner without calling Groq when no key is set", async () => {
    delete process.env.GROQ_API_KEY;
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    };
    const plan = await planSearch(
      { goal: "cari info loker web developer", maxQueries: 5 },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(calls, 0);
    assert.equal(plan.source, "rules");
  });

  it("skips the Groq planner when the shared AI limiter is saturated", async () => {
    process.env.GROQ_API_KEY = "test-key";
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    };
    const plan = await planSearch(
      { goal: "cari info loker web developer", maxQueries: 5 },
      {
        groqDeps: {
          fetchImpl,
          timeoutMs: 2000,
          rateLimiter: {
            acquire: async () => undefined,
            isSaturated: () => true,
          },
        },
      },
    );
    assert.equal(calls, 0);
    assert.equal(plan.source, "rules");
  });

  it("uses a fallback model when the primary planner model is rate limited", async () => {
    process.env.GROQ_API_KEY = "test-key";
    process.env.GROQ_FALLBACK_MODELS = "fallback-model";
    const models: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      models.push(body.model);
      if (body.model !== "fallback-model") {
        return new Response(JSON.stringify({ error: { message: "limit" } }), {
          status: 429,
          headers: { "Retry-After": "120" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "People looking for a logo designer.",
                  queries: [
                    "need logo designer",
                    "jasa desain logo",
                    "butuh desain logo",
                    "logo designer hiring",
                  ],
                  criteria: {
                    intents: ["needs_service"],
                    include_keywords: ["logo"],
                    exclude_keywords: [],
                    relevant_only: false,
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const plan = await planSearch(
      { goal: "cari orang yang butuh jasa desain logo", maxQueries: 4 },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(models.length, 2);
    assert.equal(models[1], "fallback-model");
    assert.equal(plan.source, "ai");
  });
});

describe("heuristic pre-filter", () => {
  it("classifies clearly irrelevant posts locally without a provider call", () => {
    const negative = prefilterNonRelevant({
      content:
        "Hot take: most small businesses don't need a fancy website, they need a clear offer.",
    });
    assert.ok(negative);
    assert.equal(negative.isRelevant, false);
    assert.equal(negative.classification, "Not Relevant");

    const job = prefilterNonRelevant({
      content: "Lowongan web developer untuk kantor kami, kirim CV sekarang.",
    });
    assert.ok(job);
    assert.equal(job.isRelevant, false);
    assert.equal(job.postIntent, "hiring");

    const offering = prefilterNonRelevant({
      content: "Saya buka jasa pembuatan website untuk UMKM.",
    });
    assert.ok(offering);
    assert.equal(offering.postIntent, "offering_service");
  });

  it("leaves potential leads for AI analysis", () => {
    assert.equal(
      prefilterNonRelevant({
        content:
          "Butuh jasa pembuatan website untuk toko online saya, ada rekomendasi?",
      }),
      null,
    );
    assert.equal(
      prefilterNonRelevant({
        content: "Anyone know a good web developer? Need a landing page.",
      }),
      null,
    );
  });
});
