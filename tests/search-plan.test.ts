import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  analyzeHeuristic,
  detectNonBuyerGuard,
  prefilterNonRelevant,
} from "@/lib/ai/heuristic";
import { planSearch } from "@/lib/ai/planner";
import type {
  LeadAnalysisRecord,
  SearchPlanCriteria,
  SearchResultItem,
} from "@/lib/domain";
import {
  DEFAULT_GENERIC_BUYER_QUERIES,
  applyLearnedPreferencesToPlan,
  ensureGenericBuyerQueries,
  ensureInventoryBuyerQueries,
  ensureInventoryCriteria,
  filterSearchResultsByCriteria,
  hasIndonesianQuery,
  inferPostIntent,
  matchesSearchItemCriteria,
  normalizeRawSearchPlan,
  planSearchWithRules,
} from "@/lib/search-plan";
import { emptyLearnedPreferences } from "@/lib/learning";
import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";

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
    promptVersion: "v2.7",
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
    assert.ok(plan.queries.includes("butuh website"));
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
    assert.ok(plan.queries.includes("butuh website"));
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("need a web app"));
    assert.ok(plan.criteria.includeKeywords.includes("website"));
    assert.ok(plan.criteria.includeKeywords.includes("situs"));
    assert.ok(plan.criteria.includeKeywords.includes("toko online"));
  });

  it("includes inventory and custom-app buyer queries and criteria for website goals", () => {
    const generic = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
    });
    assert.ok(generic.queries.includes("butuh aplikasi inventory"));
    assert.ok(generic.queries.includes("need an inventory app"));
    for (const keyword of [
      "inventory",
      "inventaris",
      "stok",
      "stock",
      "sku",
      "barcode",
      "purchase order",
      "stock opname",
      "multi-user",
      "multi-harga",
      "aplikasi kasir",
      "point of sale",
      "otomatisasi",
      "aplikasi custom",
    ]) {
      assert.ok(
        generic.criteria.includeKeywords.includes(keyword),
        `expected website criteria to include ${keyword}`,
      );
    }

    const inventory = planSearchWithRules({
      goal: "cari pemilik toko yang butuh aplikasi inventory custom",
      maxQueries: 10,
    });
    assert.deepEqual(inventory.criteria.intents, ["needs_service"]);
    assert.ok(inventory.queries.includes("butuh aplikasi inventory"));
    assert.ok(inventory.queries.includes("need custom inventory software"));
    assert.ok(inventory.criteria.includeKeywords.includes("multi-harga"));
    assert.ok(inventory.criteria.includeKeywords.includes("barcode"));

    const unrelated = planSearchWithRules({
      goal: "cari orang yang butuh jasa desain logo",
      maxQueries: 10,
    });
    assert.ok(
      unrelated.queries.every(
        (query) => !/inventory|stok|kasir/i.test(query),
      ),
    );
    assert.ok(!unrelated.criteria.includeKeywords.includes("inventory"));
  });

  it("keeps inventory coverage when repairing an AI buyer plan", () => {
    const rules = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
    });
    const aiPlan = {
      summary: "Website buyers.",
      queries: [
        "need website redesign",
        "looking for ecommerce developer",
        "need online store builder",
        "want landing page help",
        "need web app developer",
        "butuh jasa toko online",
        "cari pembuat aplikasi web",
        "ingin website company profile",
        "mau bikin landing page",
        "butuh bantuan payment gateway",
      ],
      criteria: {
        intents: ["needs_service" as const],
        includeKeywords: ["website", "web developer"],
        excludeKeywords: [],
        relevantOnly: false,
      },
      source: "ai" as const,
    };
    const withQueries = ensureInventoryBuyerQueries(
      aiPlan,
      rules,
      10,
      "all",
      [],
    );
    assert.ok(withQueries.queries.includes("need an inventory app"));
    assert.ok(withQueries.queries.includes("butuh aplikasi inventory"));
    assert.equal(withQueries.queries[0], "need website redesign");
    const withCriteria = ensureInventoryCriteria(withQueries, rules);
    assert.ok(withCriteria.criteria.includeKeywords.includes("website"));
    assert.ok(withCriteria.criteria.includeKeywords.includes("web developer"));
    assert.ok(withCriteria.criteria.includeKeywords.includes("inventory"));
    assert.ok(withCriteria.criteria.includeKeywords.includes("stok"));
    assert.ok(withCriteria.criteria.includeKeywords.includes("barcode"));
  });

  it("plans effective buyer queries for a systems-or-website goal", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari orang yang sedang butuh dibuatkan sebuah sistem atau website",
      maxQueries: 5,
    });
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.ok(plan.queries.includes("bikinin website"));
    assert.ok(plan.queries.includes("butuh website"));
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
      "butuh website",
      "cari jasa website",
      "butuh jasa website",
      "butuh dibuatkan website",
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
      "website developer needed",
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

  it("supports twenty rotated query variations for website and generic topics", () => {
    const website = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 20,
    });
    assert.equal(website.queries.length, 20);
    assert.equal(new Set(website.queries).size, 20);
    assert.ok(website.queries.some(hasIndonesianQuery));
    assert.ok(website.queries.some((query) => !hasIndonesianQuery(query)));
    assert.ok(
      website.queries.some((query) => /inventory|stok/i.test(query)),
    );

    const generic = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 20,
    });
    assert.equal(generic.queries.length, 20);
    assert.equal(new Set(generic.queries).size, 20);
    assert.ok(generic.queries.some(hasIndonesianQuery));
    assert.ok(generic.queries.some((query) => !hasIndonesianQuery(query)));

    const indonesian = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 20,
      language: "id",
    });
    assert.equal(indonesian.queries.length, 20);
    assert.ok(indonesian.queries.every(hasIndonesianQuery));

    const english = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 20,
      language: "en",
    });
    assert.equal(english.queries.length, 20);
    assert.ok(
      english.queries
        .slice(1)
        .every((query) => !hasIndonesianQuery(query)),
    );

    const rotatedA = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 20,
      rotationSeed: 100,
    });
    const rotatedB = planSearchWithRules({
      goal: "cari pemilik yang butuh jasa desain",
      keywords: ["toko kue"],
      maxQueries: 20,
      rotationSeed: 101,
    });
    assert.notDeepEqual(rotatedA.queries, rotatedB.queries);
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
          "website developer needed",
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
    assert.ok(plan.queries.includes("need a website"));
    assert.ok(plan.queries.includes("website developer needed"));
    assert.ok(!plan.queries.includes("jasa website"));
    assert.ok(!plan.queries.includes("bikin website"));
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.deepEqual(plan.criteria.includeKeywords, ["website"]);
    assert.equal(plan.criteria.relevantOnly, true);
  });

  it("drops seller and generic-topic queries from buyer plans", () => {
    const plan = normalizeRawSearchPlan(
      {
        queries: [
          "jasa website",
          "jasa bikin website",
          "bikin landing page",
          "toko online",
          "website for restaurant",
          "butuh toko online",
          "need a website",
          "looking for web developer",
        ],
        criteria: {
          intents: ["needs_service"],
          include_keywords: ["website"],
          exclude_keywords: [],
          relevant_only: true,
        },
      },
      { maxQueries: 10 },
    );
    assert.ok(plan);
    assert.deepEqual(plan.queries, [
      "butuh toko online",
      "need a website",
      "looking for web developer",
    ]);
  });

  it("rejects an AI plan without usable queries", () => {
    assert.equal(
      normalizeRawSearchPlan({ queries: [] }, { maxQueries: 5 }),
      null,
    );
  });
});

describe("goal context qualifiers", () => {
  it("keeps niche and location context in website buyer plans", () => {
    const plan = planSearchWithRules({
      goal: "cari pemilik toko kue di bandung yang butuh website",
      maxQueries: 8,
    });
    assert.deepEqual(plan.criteria.intents, ["needs_service"]);
    assert.ok(
      plan.queries.some((query) => /toko kue bandung/i.test(query)),
      `expected a targeted Indonesian query, got ${plan.queries.join(" | ")}`,
    );
    assert.ok(
      plan.queries.some((query) =>
        /need website for bakery bandung/i.test(query),
      ),
      `expected a targeted English query, got ${plan.queries.join(" | ")}`,
    );
    assert.ok(plan.criteria.includeKeywords.includes("toko kue bandung"));
    assert.ok(plan.criteria.includeKeywords.includes("bandung"));
    assert.ok(plan.criteria.includeKeywords.includes("bakery bandung"));
  });

  it("does not inject qualifier noise for a generic website goal", () => {
    const plan = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 5,
    });
    assert.ok(
      plan.queries.every(
        (query) => !/untuk\s*$|for\s*$/i.test(query),
      ),
    );
    assert.ok(!plan.criteria.includeKeywords.includes("customer"));
    assert.ok(!plan.criteria.includeKeywords.includes("saya"));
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
    assert.match(analysis.suggestedReply ?? "", /^Halo kak @dapur\.melati!/);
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

  it("detects custom inventory app buyers and tailors the reply to their features", () => {
    const analysis = analyzeHeuristic({
      content:
        "Butuh aplikasi inventory custom: stok masuk/keluar, stok real-time, SKU, scan barcode, batch PO, multi-user, multi-harga.",
      authorIdentifier: "toko.abc",
    });
    assert.equal(analysis.classification, "Web Application Needed");
    assert.equal(analysis.postIntent, "needs_service");
    assert.equal(analysis.isRelevant, true);
    assert.ok(analysis.score >= 75);
    assert.equal(
      analysis.intent,
      "Needs a custom inventory or business app built",
    );
    assert.ok(analysis.topics.includes("inventory management"));
    assert.ok(analysis.topics.includes("web app"));
    for (const feature of [
      "stok masuk/keluar",
      "stok real-time",
      "SKU",
      "scan barcode",
      "batch PO",
      "multi-user",
      "multi-harga",
    ]) {
      assert.ok(
        analysis.requirements.some((item) =>
          item.toLowerCase().includes(feature.toLowerCase()),
        ),
        `expected requirements to include ${feature}`,
      );
    }
    const reply = analysis.suggestedReply ?? "";
    assert.match(reply, /^Halo kak @toko\.abc!/);
    assert.ok(reply.includes("aplikasi inventory custom"));
    for (const phrase of [
      "stok masuk/keluar",
      "stok real-time",
      "SKU",
      "scan barcode",
      "batch PO",
      "multi-user",
      "multi-harga",
      "free demo",
      "Portfolio:",
    ]) {
      assert.ok(reply.includes(phrase), `expected reply to include ${phrase}`);
    }
    assert.equal(reply.split(PORTFOLIO_URL).length - 1, 1);
    assert.ok(reply.length <= THREADS_REPLY_MAX_CHARS);

    const short = analyzeHeuristic({
      content: "Butuh aplikasi inventory custom untuk toko saya.",
      authorIdentifier: "warung.abc",
    });
    assert.equal(short.classification, "Web Application Needed");
    assert.match(
      short.suggestedReply ?? "",
      /^Halo kak @warung\.abc! Kebetulan saya bisa bantu develop aplikasi inventory custom/,
    );
    assert.ok((short.suggestedReply ?? "").length <= THREADS_REPLY_MAX_CHARS);
  });

  it("keeps inventory how-to and provider posts out of buyer leads", () => {
    const howto =
      "Cara bikin barcode di Excel untuk stok barang, gampang banget!";
    assert.ok(detectNonBuyerGuard(howto));
    const howtoAnalysis = analyzeHeuristic({ content: howto });
    assert.equal(howtoAnalysis.isRelevant, false);

    const provider =
      "Saya jual jasa pembuatan aplikasi kasir custom, DM ya!";
    assert.ok(detectNonBuyerGuard(provider));
    const providerAnalysis = analyzeHeuristic({ content: provider });
    assert.equal(providerAnalysis.isRelevant, false);
    assert.equal(providerAnalysis.postIntent, "offering_service");

    const hiring = analyzeHeuristic({
      content: "Lowongan programmer untuk aplikasi inventory, kirim CV.",
    });
    assert.equal(hiring.isRelevant, false);
    assert.equal(hiring.postIntent, "hiring");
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

  it("accepts up to twenty AI-planned query variations", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const queries = [
      "need a website",
      "looking for web developer",
      "need a web app",
      "website developer needed",
      "need website for business",
      "need a landing page",
      "need a company profile",
      "need custom web app",
      "need an inventory app",
      "need custom inventory software",
      "bikinin website",
      "butuh website",
      "butuh jasa website",
      "cari jasa website",
      "butuh dibuatkan website",
      "butuh landing page",
      "butuh company profile",
      "butuh aplikasi inventory",
      "butuh sistem stok",
      "butuh aplikasi kasir",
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
      {
        goal: "saya ingin mencari customer yang butuh website",
        maxQueries: 20,
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 20);
    assert.equal(new Set(plan.queries).size, 20);
    assert.ok(plan.queries.some(hasIndonesianQuery));
    assert.ok(plan.queries.some((query) => !hasIndonesianQuery(query)));
  });

  it("keeps a generic buyer-intent query inside a full ten-query AI plan", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const queries = [
      "need website redesign",
      "looking for ecommerce developer",
      "need online store builder",
      "want landing page help",
      "need web app developer",
      "butuh jasa toko online",
      "cari pembuat aplikasi web",
      "ingin website company profile",
      "mau bikin landing page",
      "butuh bantuan payment gateway",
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
    assert.ok(
      plan.queries.some((query) =>
        DEFAULT_GENERIC_BUYER_QUERIES.some(
          (generic) => generic.toLowerCase() === query.toLowerCase(),
        ),
      ),
      `expected a generic buyer query in ${JSON.stringify(plan.queries)}`,
    );
  });

  it("keeps inventory buyer coverage in a full AI website plan", async () => {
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
                    "need website redesign",
                    "looking for ecommerce developer",
                    "need online store builder",
                    "want landing page help",
                    "need web app developer",
                    "need custom website",
                    "looking for web developer",
                    "need landing page",
                    "need company profile",
                    "need website for business",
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
    const plan = await planSearch(
      { goal: "saya ingin mencari customer yang butuh website", maxQueries: 10 },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(plan.source, "ai");
    assert.equal(plan.queries.length, 10);
    assert.ok(plan.queries.includes("need an inventory app"));
    assert.ok(plan.queries.includes("butuh aplikasi inventory"));
    assert.equal(plan.queries[0], "need website redesign");
    assert.ok(plan.criteria.includeKeywords.includes("website"));
    assert.ok(plan.criteria.includeKeywords.includes("inventory"));
    assert.ok(plan.criteria.includeKeywords.includes("stok"));
    assert.ok(plan.criteria.includeKeywords.includes("barcode"));
  });

  it("reserves generic buyer slots by replacing only the tail of a full plan", () => {
    const aiQueries = [
      "need website redesign",
      "looking for ecommerce developer",
      "need online store builder",
      "want landing page help",
      "need web app developer",
      "butuh jasa toko online",
      "cari pembuat aplikasi web",
      "ingin website company profile",
      "mau bikin landing page",
      "butuh bantuan payment gateway",
    ];
    const result = ensureGenericBuyerQueries(
      aiQueries,
      ["butuh website", "need a website"],
      10,
      "all",
    );
    assert.equal(result.length, 10);
    assert.deepEqual(result.slice(0, 8), aiQueries.slice(0, 8));
    assert.ok(result.includes("butuh website"));
    assert.ok(result.includes("need a website"));
    assert.ok(
      result.every((query) => typeof query === "string" && query.length > 0),
    );

    const alreadyGeneric = [
      "need website redesign",
      "butuh website",
      ...aiQueries.slice(0, 8),
    ];
    assert.deepEqual(
      ensureGenericBuyerQueries(
        alreadyGeneric,
        ["butuh website", "need a website"],
        10,
        "all",
      ),
      alreadyGeneric,
    );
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
    assert.ok(indonesian.queries.includes("butuh jasa website"));
    assert.ok(indonesian.queries.includes("bikinin website"));
    assert.ok(!indonesian.queries.includes("jasa bikin website"));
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

  it("passes learned preferences to the planner prompt and personalizes the AI plan", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const preferences = emptyLearnedPreferences();
    preferences.preferredTopics = ["kasir"];
    preferences.preferredKeywords = ["qris"];
    preferences.suppressedTopics = ["promo"];
    let prompt = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      prompt = body.messages.map((message) => message.content).join("\n");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Buyers who need a website.",
                  queries: [
                    "butuh website",
                    "need a website",
                    "jasa website",
                    "website developer",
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
    };
    const plan = await planSearch(
      {
        goal: "saya ingin mencari customer yang butuh website",
        maxQueries: 10,
        preferences,
      },
      { groqDeps: { fetchImpl, rateLimiter: null, timeoutMs: 2000 } },
    );
    assert.equal(plan.source, "ai");
    assert.match(prompt, /\[LEARNED_PREFERENCES_START\]/);
    assert.match(prompt, /Preferred topics\/phrases: kasir/);
    assert.match(prompt, /Preferred keywords: qris/);
    assert.match(prompt, /Topics\/phrases to avoid emphasizing: promo/);
    assert.ok(
      plan.queries.some((query) => /kasir|qris/i.test(query)),
      `expected learned query in plan: ${JSON.stringify(plan.queries)}`,
    );
    assert.ok(plan.criteria.includeKeywords.includes("kasir"));
    assert.ok(plan.criteria.includeKeywords.includes("qris"));
    assert.equal(plan.criteria.includeKeywords.includes("promo"), false);
  });
});

describe("learned preference plan personalization", () => {
  it("adds buyer-compatible learned queries and criteria terms in the goal language", () => {
    const preferences = emptyLearnedPreferences();
    preferences.preferredTopics = ["kasir", "promo jasa"];
    preferences.preferredKeywords = ["qris"];
    preferences.suppressedTopics = ["promo jasa"];
    const plan = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
      language: "id",
      preferences,
    });
    assert.ok(plan.queries.includes("butuh kasir"));
    assert.ok(plan.queries.includes("cari kasir"));
    assert.ok(plan.queries.includes("butuh qris"));
    assert.ok(plan.queries.every(hasIndonesianQuery));
    assert.ok(plan.criteria.includeKeywords.includes("kasir"));
    assert.ok(plan.criteria.includeKeywords.includes("qris"));
    assert.equal(
      plan.criteria.includeKeywords.includes("promo jasa"),
      false,
      "suppressed learned terms must not be added",
    );
    assert.equal(
      plan.queries.some((query) => /promo/i.test(query)),
      false,
    );
    assert.ok(plan.queries.length <= 10);
    assert.ok(plan.criteria.includeKeywords.includes("website"));
  });

  it("does not seed an empty include-keyword filter with learned terms", () => {
    const base = planSearchWithRules({
      goal: "saya ingin mencari customer yang butuh website",
      maxQueries: 10,
      language: "id",
    });
    const plan = applyLearnedPreferencesToPlan(
      { ...base, criteria: { ...base.criteria, includeKeywords: [] } },
      (() => {
        const preferences = emptyLearnedPreferences();
        preferences.preferredTopics = ["kasir"];
        return preferences;
      })(),
      { maxQueries: 10, language: "id" },
    );
    assert.deepEqual(plan.criteria.includeKeywords, []);
    assert.ok(plan.queries.some((query) => query.includes("kasir")));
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
    for (const content of [
      "Butuh aplikasi inventory custom: stok masuk/keluar, stok real-time, SKU, scan barcode, batch PO, multi-user, multi-harga.",
      "Butuh sistem stok barang untuk toko saya, ada rekomendasi?",
      "Mau bikin aplikasi kasir dan stok untuk warung, fitur laporan penjualan dan stok menipis.",
      "Need a custom app for my shop to track stock and suppliers.",
    ]) {
      assert.equal(
        prefilterNonRelevant({ content }),
        null,
        `inventory/custom-app buyer should reach AI analysis: ${content}`,
      );
    }
  });

  it("prefilters inventory how-to, provider, and hiring posts locally", () => {
    const howto = prefilterNonRelevant({
      content: "Cara bikin barcode di Excel untuk stok barang, gampang banget!",
    });
    assert.ok(howto);
    assert.equal(howto.isRelevant, false);

    const provider = prefilterNonRelevant({
      content: "Saya jual jasa pembuatan aplikasi kasir custom, DM ya!",
    });
    assert.ok(provider);
    assert.equal(provider.postIntent, "offering_service");

    const hiring = prefilterNonRelevant({
      content: "Lowongan programmer untuk aplikasi inventory, kirim CV.",
    });
    assert.ok(hiring);
    assert.equal(hiring.postIntent, "hiring");

    const jobSeeker = prefilterNonRelevant({
      content:
        "Open to work as a web developer, looking for a job building websites.",
    });
    assert.ok(jobSeeker);
    assert.equal(jobSeeker.isRelevant, false);
    assert.equal(jobSeeker.classification, "Not Relevant");
    assert.equal(
      prefilterNonRelevant({
        content: "Saya butuh website untuk portofolio lamaran kerja.",
      }),
      null,
      "a direct first-person buyer need reaches AI analysis",
    );
  });

  it("guards provider ads, advice, and discussion posts from buyer results", () => {
    const nonBuyerPosts: Array<{
      content: string;
      intent: "offering_service" | "discussion" | "hiring";
    }> = [
      {
        content:
          "Anyone need a landing page? Just DM me! I have slots open this week.",
        intent: "offering_service",
      },
      {
        content:
          "My client from the USA said this about my work 🧡 Need a landing page? DM me 📩 #webdesign #landingpage",
        intent: "offering_service",
      },
      {
        content:
          "I build fast, responsive websites in React.js & Next.js. Figma to Code. If you need a Business Website or E-commerce Website, DM me.",
        intent: "offering_service",
      },
      {
        content:
          "Hey guys I got an website developer who creates website at $50 3 responsive pages html website anyone interested dm now limited time offer",
        intent: "offering_service",
      },
      {
        content:
          "Looking for web designers. I've got 70 businesses and e-commerce stores that launched in the last 30 minutes with problems on their sites and no one working on them.",
        intent: "offering_service",
      },
      {
        content:
          "Sedang mencari jasa pembuatan website untuk bisnis? Aku bisa bantu hubungkan dengan tim pengembang website untuk berbagai kebutuhan. Tertarik mengembangkan bisnis secara digital? Feel free to DM!",
        intent: "offering_service",
      },
      {
        content:
          "🚀 Looking to take your business online? Need a professional website, eCommerce store, mobile app, or custom business software? NovaTek is here to turn your ideas into digital solutions. WhatsApp: +92 314 3049846",
        intent: "offering_service",
      },
      {
        content:
          "I'm looking for 5 freelancers to collaborate with. Web developers, funnel builders, automation specialists. There's no cost to participate. DM me if you're interested.",
        intent: "offering_service",
      },
      {
        content:
          "You locked the door for the holidays. Did you check your ads? They can keep running while you're away. What happens if someone contacts your business while you're closed?",
        intent: "discussion",
      },
      {
        content:
          "Cyber Monday is tomorrow. Please support local and small businesses wherever possible. If you're a small business, feel free to post a link to your online store.",
        intent: "discussion",
      },
      {
        content:
          "You need: A landing page A simple product A Stripe account 90% of devs overcomplicate this",
        intent: "discussion",
      },
      {
        content:
          "Bikin landing page, konten iklan, set campaign iklan sampai publish biasanya butuh waktu 1-2 jam Sekarang cuman 10 menit zeahahah",
        intent: "discussion",
      },
      {
        content:
          "Cobain guys minta AI kalian bikin landing page / design UI pake design system ini 😬👇🏻",
        intent: "discussion",
      },
      {
        content:
          "Sebelum bikin website, coba jawab: pelanggan perlu ngapain di sana? Kalau belum tahu mulai dari mana, coba susun kebutuhan dan estimasinya.",
        intent: "discussion",
      },
      {
        content:
          "Is there a website or app where old ppl need friends? Like I wanna go sit with a grandma or grandpa and just talk.",
        intent: "discussion",
      },
      {
        content:
          "Hai warga Threads! 👋 Ada tambahan lowongan kerja nih buat warga-wargi yang punya pengalaman sebagai Leader Gudang! Diutamakan memiliki pengalaman di bidang e-commerce (Shopee, TikTok Shop, Tokopedia).",
        intent: "hiring",
      },
      {
        content:
          "Do you need a website for your business? Start with a link. With 24 every business gets a free storefront in 47 languages. From the Plus plan that link becomes your own website.",
        intent: "offering_service",
      },
      {
        content:
          "You need a new website for your business. We've got you covered. #theBlur #WebDevelopment #Branding",
        intent: "offering_service",
      },
      {
        content:
          "warga threads yang punya usaha, aku ada kado natal 🎄 aku mau bikinin website gratis buat 2 usaha. isinya halaman utama, katalog, tentang usaha, cara pesan, kontak, plus tombol order ke WA. imbalannya cuma satu, hasilnya boleh aku pajang di portofolio mau ikut?",
        intent: "offering_service",
      },
      {
        content:
          "Our Portfolio! 🧐 Sistem Informasi Rekam Medis Klinik Gigi Bright Dental Bali Ingin buat website untuk perusahaan kamu? Konsultasi Gratis Disini Yuk ⤵️ 📲 0821-4732-7611 #jasapembuatanwebsite",
        intent: "offering_service",
      },
      {
        content:
          "Start your online store today. Secure, responsive, easy to manage e-commerce websites. Let's build your online store. digiroxglobal.com Ecommerce #OnlineStore #DigiRox",
        intent: "offering_service",
      },
      {
        content:
          "Everyone has an idea sitting in their notes app. Most of them never become a real website. We're Origin Tech. We build e-commerce sites for new brands and help students with their FYPs. What's the idea you've been sitting on?",
        intent: "offering_service",
      },
      {
        content:
          "Hi Threads 👋 We're Kridlix, a digital marketing agency in Rajkot. We help local businesses get more customers through four roads: 01 Get found on Google 02 Ads that reach buyers 03 A speedy website that opens fast on any phone 04 Reels that get seen.",
        intent: "offering_service",
      },
      {
        content:
          "“What's stopping you from getting a website for your business?” If you need any, let’s connect",
        intent: "offering_service",
      },
      {
        content:
          "Web hasil AI error atau berantakan di HP? Nggak usah bongkar dari nol, kirim screenshot error-nya aja. ✅ Bug, form & layout responsif ✅ Landing page simpel 💬 DM “CEK”, aku bantu lihat dulu masalahnya.",
        intent: "offering_service",
      },
      {
        content:
          "Redesigned D'Sweet's homepage for a cleaner look, featuring product slides and quick add-to-cart. Built with WordPress + Elementor. Open for freelance work. DM me! #WebDesign #UIUX",
        intent: "offering_service",
      },
      {
        content:
          "You’d think a company that builds websites would be a little more excited when someone says, “We need a website.” We are. We just have one question first. Okay, a few. 😅 Swipe to see why we ask. →",
        intent: "offering_service",
      },
      {
        content:
          "The slow month is the worst time to test a new website. Nobody's sending real requests. In July you know exactly what the form has to handle. Build the new site beside the old one in Revamp, send it one test request, and switch when it lands.",
        intent: "discussion",
      },
      {
        content:
          "Mau jadi CS e-commerce? Pahami dapurnya. 🛒 Shopify: cek order, edit alamat, proses refund, cancel pesanan, bikin kode diskon. 📦 3PL (gudang pihak ketiga): order masuk → dipick → dipack → dikirim → sampai.",
        intent: "discussion",
      },
      {
        content:
          "Bikin website buat bisnis kecil nggak harus selalu mahal, kan? Aku lagi mau buka jasa pembuatan landing page dengan harga ekonomis, khususnya buat teman-teman yang punya UMKM. Siapa tahu ada yang lagi butuh buat bisnisnya. Kalau mau tanya-tanya dulu soal harga, langsung DM aja ya!",
        intent: "offering_service",
      },
      {
        content:
          "Redesign, accessibility audit, branding, e-commerce, or digital marketing: if it lives online, we can help you plan the next version. DM us \"Website\" for next steps. https://slab.digital",
        intent: "offering_service",
      },
      {
        content:
          "Setiap bisnis punya alur yang berbeda, jadi aplikasinya pun harus beda 💡 ✅ Pulsa & PPOB otomatis ✅ Website perumahan dengan denah interaktif. Punya ide aplikasi untuk bisnismu? Yuk diskusi dulu, tidak perlu rancangan lengkap 🤝 DM aja! #jasapembuatanaplikasi",
        intent: "offering_service",
      },
      {
        content:
          "Before your web hosting renews, check your invoice and renewal screen. The next charge date can come before the plan ends. You may not need to move your website at all. https://www.logicde.com/blog/small-business-website-hosting-costs/ #WebHosting",
        intent: "discussion",
      },
      {
        content:
          "Hey everyone, I just vibecoded a web app that translates books and emails you the translated EPUB. It currently supports translating into Vietnamese and English. It's all free, so feel free to use it whenever you need it.",
        intent: "discussion",
      },
      {
        content:
          "🚀 Looking for Web Projects? We have multiple web development projects and opportunities available for anyone interested in collaborating or working with us. If you're looking for web projects, freelance opportunities, or potential business collaborations, feel free to reach out!",
        intent: "offering_service",
      },
      {
        content:
          "Lagi pengen nyobain bikin project web app sama konten video pakai AI. Menurut kalian mending subscribe ChatGPT atau Claude? Kasih alasannya dong, thx",
        intent: "discussion",
      },
      {
        content:
          "Nyicil agenda tahunan sebelum lebaran, gas tuker uang biar nanti puasanya insyaAllah bisa lebih fokus guys hwehehe cepet banget prosesnya, dateng gak sampe 5 menit selesai.. tapi emang perlu book dulu lewat website pintar bank BI ya..",
        intent: "discussion",
      },
      {
        content:
          "Xbox live went down right when I wanted to play some gta. Great. Explain to me why I need to be online to play a single player story mode? Even if Rockstar has an online store for the story mode it should just be “unavailable” until you reconnect to the internet.",
        intent: "discussion",
      },
      {
        content:
          "Check outmy online store yall. Give me all the feedback. https://veteransoldier.myshopify.com/collections/all",
        intent: "discussion",
      },
      {
        content:
          "AI BUILDERS!! 🎄🔥🔥 Drop your business or side hustle with links below! 👇 the goal is to help EVERYBODY grow their reach because there's enough opportunity for ALL OF US TO WIN! 💯 Follow, connect, and show some love! 🔥",
        intent: "discussion",
      },
      {
        content:
          "If you’re a Christian business owner who believes God is going to do extraordinary things in your business in 2027… let’s connect! 🙏🏼",
        intent: "discussion",
      },
      {
        content:
          "🏥 NEED A WEBSITE FOR YOUR CLINIC OR HEALTHCARE BUSINESS? GET IT LIVE WITHIN JUST 7 DAYS! Contact us today.",
        intent: "offering_service",
      },
      {
        content:
          "🚀 Need a Website or App for your business? Get a professional website starting at ₹29,999. DM now!",
        intent: "offering_service",
      },
      {
        content:
          "Need a professional website for your business? Zanhost delivers fast, secure and affordable websites.",
        intent: "offering_service",
      },
      {
        content:
          "Why do you not have a website for your business? Let's fix that today.",
        intent: "discussion",
      },
      {
        content: "Tipi tipi tap… which one will you pick? Website atau aplikasi?",
        intent: "discussion",
      },
      {
        content:
          "Bingung cara pakai AI buat bikin aplikasi? Saya pengen bikin aplikasi database (bank) soal Matematika buat anak, tapi masih cari aja lah yg gratisan di threads.",
        intent: "discussion",
      },
      {
        content:
          "LOOKING FOR A LOGO DESIGNER for my new brand. DM your portfolio and rates.",
        intent: "discussion",
      },
      {
        content:
          "We could use your help. As part of our updated website, we’re building two new features: an Undo Trump tracker and a Justice Tracker.\n\nFor the Justice Tracker, we’re putting together a public record of everyone shot by federal immigration agents since January 2025. We want to make sure we’re not missing anyone.\n\nHere’s our working list, which includes ICE, Border Patrol and related federal law enforcement shootings.",
        intent: "discussion",
      },
      {
        content:
          "Opus 5.6 nggak ada obat. Gue minta bikinin personal website, minta isinya project vibe codingan gue, jadinya begini.\n\nSekarang udah online di febiyan.com (tapi link keluarnya gue disable dulu).",
        intent: "discussion",
      },
      {
        content: "Butuh website portofolio kaya gini? Cek link di bio 😉",
        intent: "offering_service",
      },
      {
        content:
          "Warga, tolong bantu jelaskan ke macanler (mama cantik satu toddler) dengan bahasa yang sangat mudah dipahami.\nSaya buat app tracker di gemini, nah kan bentuknya jadi HTML ya, gimana caranya buar jadi URL / website yang bisa di akses (minimal 1 orang aja krn buatnya cuma untuk suami dan saya).",
        intent: "discussion",
      },
      {
        content:
          "I’m looking for a volunteer developer for our academy’s website. The main thing is that the website should be as user-friendly as possible, without using AI, and it doesn’t need to be beautiful.\n\nAs a reward, you’ll receive a letter of recommendation from the president of our international research academy Stemgrid!",
        intent: "discussion",
      },
    ];

    for (const { content, intent } of nonBuyerPosts) {
      const analysis = analyzeHeuristic({ content });
      assert.equal(
        analysis.isRelevant,
        false,
        `should not be relevant: ${content}`,
      );
      assert.equal(analysis.postIntent, intent, content);
      assert.equal(analysis.suggestedReply, null, content);
      assert.ok(analysis.score < 50, content);

      const prefiltered = prefilterNonRelevant({ content });
      assert.ok(prefiltered, `should prefilter locally: ${content}`);
      assert.equal(prefiltered.isRelevant, false, content);

      const stored = makeItem({
        content,
        analysis: makeAnalysis({
          isRelevant: true,
          postIntent: "needs_service",
          classification: "Website Development Needed",
          score: 87,
          priority: "High",
        }),
      });
      assert.equal(
        matchesSearchItemCriteria(stored, buyerCriteria),
        false,
        `stored analysis must not satisfy buyer criteria: ${content}`,
      );
    }
  });

  it("keeps genuine buyer posts, including low-intent ones, out of the guard", () => {
    const genuine = [
      "I need somebody to create an online store for me asap on my website",
      "Halo warga, adakah yg freelance bikin web untuk jualan. Budget umkm ya, dm aja portofolio nya🤗",
      "Need a landing page. If anyone interested message me. thanks -low budget",
      "Ada yang bisa bikinin website toko online (e-commerce) seperti gambar dibawah ini? Boleh spill portofolio, estimasi waktu, dan range budget-nya di reply or dm ya.",
      "I'm looking for a web developer to build a company profile site. DM me your portfolio.",
      "We're looking for a web designer for our clinic website. Please share your portfolio.",
      "I want to start my online store and need a website. Any recommendations?",
      "Butuh website untuk relawan kami agar bisa koordinasi donasi.",
      "I need a website for my nonprofit organization to accept donations.",
    ];
    for (const content of genuine) {
      assert.equal(detectNonBuyerGuard(content), null, content);
      assert.equal(analyzeHeuristic({ content }).isRelevant, true, content);
    }

    const item = makeItem({
      content: genuine[0],
      analysis: makeAnalysis({ score: 87, priority: "High" }),
    });
    assert.equal(matchesSearchItemCriteria(item, buyerCriteria), true);
  });

  it("extracts the clean role topic for general Indonesian job-search goals", () => {
    const plan = planSearchWithRules({
      goal: "Bantu saya mencari lowongan kerja sebagai admin",
      maxQueries: 6,
    });
    assert.deepEqual(plan.criteria.intents, ["hiring"]);
    assert.equal(plan.criteria.relevantOnly, false);
    assert.match(plan.summary, /admin/i);
    assert.ok(plan.queries.includes("lowongan admin"));
    assert.ok(plan.queries.includes("loker admin"));
    assert.ok(plan.queries.some((query) => /hiring admin|admin job/i.test(query)));
    assert.ok(plan.criteria.includeKeywords.includes("admin"));
    assert.equal(
      plan.queries.some((query) => /web developer/i.test(query)),
      false,
    );
  });
});
