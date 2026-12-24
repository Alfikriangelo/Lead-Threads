import {
  isPlanCriteriaActive,
  isPostIntent,
  type LeadAnalysisRecord,
  type PostIntent,
  type SearchPlan,
  type SearchPlanCriteria,
  type SearchPostLanguage,
  type SearchResultItem,
} from "@/lib/domain";

export const DEFAULT_PLAN_MAX_QUERIES = 5;

const WEBSITE_TOPIC_PATTERN =
  /\b(website|web site|situs|situs web|landing page|webapp|web app|web apps|aplikasi|aplikasi web|web application|webpage|web page|laman web|sistem|online store|toko online|toko daring|olshop|e-?commerce|company profile|profil perusahaan|wordpress|shopify|desain web|web design|jasa website|bikin website|bikinin website|buat website|pembuatan website)\b/i;

const DEVELOPER_TOPIC_PATTERN =
  /\b(web developer|developer web|pengembang web|pengembang aplikasi|programmer web|web programmer|dev web|developer|programmer|pemrogram|frontend|front-end|backend|back-end|fullstack|full stack|full-stack|software engineer|software developer)\b/i;

const JOB_GOAL_PATTERN =
  /\b(loker|lowongan|lowongan kerja|hiring|rekrutmen|recruitment|vacancy|vacancies|job opening|job|posisi|dibutuhkan|we are hiring|mencari kandidat|cari kandidat|butuh karyawan|membuka lowongan|buka lowongan|rekrut|merekrut|karier|karir)\b/i;

const OFFERING_GOAL_PATTERN =
  /\b(jual jasa|menawarkan jasa|menyediakan jasa|offering service|offers? service|promosi|penyedia jasa|jasa saya|open for work|open commission|open for project|open for hire|open order|menerima order|terima order|menerima proyek|terima proyek|menerima pekerjaan|terima pekerjaan)\b/i;

const DISCUSSION_GOAL_PATTERN =
  /\b(diskusi|diskursus|opini|pendapat|bahas|membahas|trend|tren|berita|news|info tentang|apa itu|how to|tips|tanya|bertanya|sharing|berbagi|pengalaman|review|ulasan|perbandingan|versus)\b/i;

const JOB_POSTING_PATTERN =
  /\b(?:hiring|now hiring|we are hiring|job opening|open position|open role|lowongan|loker|vacancy|vacancies|recruitment|rekrutmen|dibutuhkan|dicari|kirim cv|send (?:your )?cv|apply now|apply via|join our team)\b/i;

const OFFERING_SERVICE_PATTERN =
  /\b(?:open for (?:work|project|projects|commission)|open commission|hire me|dm me for|saya (?:buka )?jasa|kami (?:buka )?jasa|menyediakan jasa|menerima jasa|terima jasa|we build (?:websites|web apps|apps)|i build (?:websites|web apps|apps)|freelance (?:web|website|developer|designer) available)\b/i;

const NEEDS_SERVICE_PATTERN =
  /\b(?:butuh|membutuhkan|need|needs|looking for|cari|mencari|want|ingin|pengen|who can help|anyone know|recommend(?:ation|ations)?|rekomendasi|butuh bantuan)\b/i;

const DISCOURSE_PATTERN =
  /^(?:diskusi|apakah|menurut|pendapat|opini|hot take|bahas|membahas|info tentang)\b/i;

const STOP_WORDS = new Set([
  "saya",
  "aku",
  "kami",
  "kita",
  "ingin",
  "mau",
  "pengen",
  "mencari",
  "cari",
  "carikan",
  "info",
  "informasi",
  "yang",
  "butuh",
  "membutuhkan",
  "need",
  "needs",
  "needed",
  "want",
  "wants",
  "looking",
  "for",
  "find",
  "search",
  "searching",
  "customer",
  "customers",
  "pelanggan",
  "calon",
  "client",
  "clients",
  "klien",
  "orang",
  "post",
  "posts",
  "threads",
  "thread",
  "tentang",
  "about",
  "dan",
  "and",
  "atau",
  "or",
  "di",
  "ke",
  "dari",
  "untuk",
  "dengan",
  "with",
  "jasa",
  "service",
  "services",
  "lowongan",
  "loker",
  "hiring",
  "kerja",
  "job",
  "vacancy",
  "rekrutmen",
  "recruitment",
  "dibutuhkan",
  "open",
  "opening",
  "position",
  "posisi",
  "sedang",
  "lagi",
  "the",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "that",
  "who",
  "i",
  "we",
  "my",
  "our",
  "me",
  "us",
  "you",
  "your",
  "are",
  "is",
  "am",
  "be",
  "been",
  "can",
  "could",
  "would",
  "should",
  "do",
  "does",
  "did",
  "please",
  "help",
  "helping",
  "find",
  "get",
  "getting",
  "some",
  "any",
  "someone",
  "somebody",
  "anyone",
  "people",
  "person",
  "folks",
  "there",
  "here",
  "have",
  "has",
  "having",
  "from",
  "about",
  "that",
  "this",
  "these",
  "those",
  "tidak",
  "nggak",
  "ngga",
  "enggak",
  "gak",
  "ga",
  "bisa",
  "dapat",
  "tolong",
  "bantu",
  "bantuan",
  "rekomendasi",
  "rekomendasiin",
  "seorang",
  "para",
  "ada",
  "perlu",
  "sebuah",
  "pingin",
  "buat",
  "bikin",
  "membuat",
  "pembuatan",
  "buatin",
  "bikinin",
  "dibuatkan",
]);

const WEBSITE_TERMS = [
  "website",
  "web site",
  "situs",
  "situs web",
  "webapp",
  "web app",
  "aplikasi",
  "sistem",
  "aplikasi web",
  "web application",
  "landing page",
  "webpage",
  "web page",
  "laman web",
  "online store",
  "toko online",
  "toko daring",
  "olshop",
  "ecommerce",
  "e-commerce",
  "company profile",
  "profil perusahaan",
  "wordpress",
  "shopify",
  "web design",
  "desain web",
];

const DEVELOPER_TERMS = [
  "web developer",
  "developer",
  "programmer",
  "pemrogram",
  "pengembang web",
  "pengembang aplikasi",
  "programmer web",
  "frontend",
  "front-end",
  "backend",
  "back-end",
  "fullstack",
  "full stack",
  "full-stack",
  "software engineer",
  "software developer",
  "website",
  "situs",
  "web app",
  "aplikasi web",
  "wordpress",
  "shopify",
];

/** Common Indonesian/English topic pairs used to broaden generic goals. */
const TOPIC_SYNONYMS: Record<string, string[]> = {
  desain: ["design"],
  design: ["desain"],
  situs: ["site", "website"],
  site: ["situs", "website"],
  website: ["situs"],
  toko: ["store", "shop"],
  store: ["toko"],
  shop: ["toko"],
  aplikasi: ["application"],
  application: ["aplikasi"],
  pengembang: ["developer"],
  developer: ["pengembang"],
  pemrogram: ["programmer"],
  programmer: ["pemrogram"],
  pemasaran: ["marketing"],
  marketing: ["pemasaran"],
  konten: ["content"],
  content: ["konten"],
  foto: ["photo", "fotografi"],
  photo: ["foto"],
  kafe: ["cafe", "coffee shop"],
  cafe: ["kafe"],
  restoran: ["restaurant"],
  restaurant: ["restoran"],
  pernikahan: ["wedding"],
  wedding: ["pernikahan"],
  fashion: ["fesyen"],
  fesyen: ["fashion"],
  properti: ["property"],
  property: ["properti"],
  pendidikan: ["education"],
  education: ["pendidikan"],
  kesehatan: ["health"],
  health: ["kesehatan"],
  kuliner: ["culinary"],
  wisata: ["travel", "tourism"],
  travel: ["wisata"],
  tourism: ["wisata"],
};

/** Directional Indonesian-to-English topic words for natural English queries. */
const INDONESIAN_TOPIC_TO_ENGLISH: Record<string, string> = {
  desain: "design",
  situs: "website",
  toko: "store",
  aplikasi: "app",
  pengembang: "developer",
  pemrogram: "programmer",
  pemasaran: "marketing",
  konten: "content",
  foto: "photo",
  fotografi: "photography",
  kafe: "cafe",
  restoran: "restaurant",
  pernikahan: "wedding",
  fesyen: "fashion",
  properti: "property",
  pendidikan: "education",
  kesehatan: "health",
  wisata: "travel",
  layanan: "services",
  produk: "product",
  usaha: "business",
  bisnis: "business",
  pelanggan: "customer",
  klien: "client",
  grafis: "graphics",
  video: "video",
  musik: "music",
  acara: "event",
  undangan: "invitation",
};

const TOPIC_ENGLISH_PHRASES: Record<string, string> = {
  "desain logo": "logo design",
  "desain grafis": "graphic design",
  "desain web": "web design",
  "aplikasi web": "web application",
  "toko online": "online store",
  "situs web": "website",
  "profil perusahaan": "company profile",
};

function englishTopicVariant(topic: string): string {
  const normalized = topic.toLowerCase().trim();
  const phrase = TOPIC_ENGLISH_PHRASES[normalized];
  if (phrase) return phrase;
  let translated = normalized;
  for (const [indonesian, english] of Object.entries(TOPIC_ENGLISH_PHRASES)) {
    if (translated.includes(indonesian)) {
      translated = translated.replaceAll(indonesian, english);
      break;
    }
  }
  return translated
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => INDONESIAN_TOPIC_TO_ENGLISH[word] ?? word)
    .join(" ");
}

const INDONESIAN_QUERY_MARKER =
  /\b(butuh|membutuhkan|jasa|bikin|bikinin|buat|pembuatan|cari|mencari|lowongan|loker|dibutuhkan|situs|toko|aplikasi|webapp|sistem|desain|untuk|yang|dengan|terima|menerima|perusahaan|layanan|jual|promo|bahas|diskusi|pendapat|rekomendasi|karyawan|kandidat|proyek|pekerjaan|kue|warung|kafe|rumah|kantor|sekolah|kampus|klinik|apotek|bengkel|laundry|katering|pernikahan|undangan|makanan|minuman|baju|sepatu|mebel|properti|tanah|masakan|laman|olshop|toko daring|e-commerce)\b/i;

const INDONESIAN_GOAL_MARKER =
  /\b(saya|aku|kami|kita|ingin|mau|pengen|pingin|cari|mencari|butuh|membutuhkan|yang|untuk|dengan|aplikasi|desain|pembuatan|jasa|bisnis|usaha|pelanggan|klien|lowongan|loker|dibutuhkan|toko|situs|buat|bikin|dan|atau|dari|ke|di|para|orang|sedang|lagi|kue|warung|kafe|rumah|kantor|sekolah|kampus|klinik|apotek|bengkel|laundry|katering|pernikahan|undangan|makanan|minuman|baju|sepatu|mebel|properti|masakan|laman|olshop)\b/i;

export function hasIndonesianQuery(query: string): boolean {
  return INDONESIAN_QUERY_MARKER.test(query);
}

export function isLikelyIndonesianGoal(goal: string): boolean {
  return INDONESIAN_GOAL_MARKER.test(goal);
}

function topicSynonyms(topic: string): string[] {
  const synonyms: string[] = [];
  for (const word of topic.toLowerCase().split(/\s+/)) {
    synonyms.push(...(TOPIC_SYNONYMS[word] ?? []));
  }
  return synonyms;
}

function cleanPhrase(value: string): string {
  return value.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
}

function cleanKeywords(values: readonly string[], max = 10): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const cleaned = cleanPhrase(value);
    if (cleaned.length < 2 || cleaned.length > 80) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= max) break;
  }
  return result;
}

function cleanQueries(
  values: readonly string[],
  maxQueries: number,
  leading: readonly string[] = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of [...leading, ...values]) {
    if (typeof value !== "string") continue;
    const cleaned = cleanPhrase(value).replace(/^["'#]+|["']+$/g, "");
    if (cleaned.length < 2 || cleaned.length > 100) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxQueries) break;
  }
  return result;
}

function userTopicKeywords(keywords: readonly string[] | undefined): string[] {
  return cleanKeywords(keywords ?? [], 5);
}

function extractGenericTopic(
  goal: string,
  keywords: readonly string[] | undefined,
): string {
  const fromKeywords = userTopicKeywords(keywords);
  if (fromKeywords.length > 0) {
    return fromKeywords[0].toLowerCase().slice(0, 60);
  }
  const words = goal
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((word) => !STOP_WORDS.has(word));
  return words.slice(0, 3).join(" ").slice(0, 60);
}

type CandidatePair = { id: string[]; en: string[] };

/**
 * Picks queries in the requested post language. In "all" mode it interleaves
 * natural Indonesian and English phrasings so both languages are represented
 * within the configured query budget.
 */
function selectCandidateQueries(
  pair: CandidatePair,
  options: {
    language: SearchPostLanguage;
    maxQueries: number;
    preferIndonesian: boolean;
  },
): string[] {
  const { language, maxQueries, preferIndonesian } = options;
  if (language === "id") return pair.id;
  if (language === "en") return pair.en;
  if (maxQueries <= 1) return preferIndonesian ? pair.id : pair.en;
  const result: string[] = [];
  const max = Math.max(pair.id.length, pair.en.length);
  for (let index = 0; index < max && result.length < maxQueries; index += 1) {
    const first = preferIndonesian ? pair.id[index] : pair.en[index];
    const second = preferIndonesian ? pair.en[index] : pair.id[index];
    if (first) result.push(first);
    if (result.length < maxQueries && second) result.push(second);
  }
  return result;
}

/**
 * Deterministic fallback planner used when the AI planner is unavailable or
 * returns an unusable plan. It still turns a natural-language goal into
 * connector queries and match criteria without any preset selector.
 */
export function planSearchWithRules(input: {
  goal: string;
  keywords?: readonly string[];
  maxQueries: number;
  language?: SearchPostLanguage;
}): SearchPlan {
  const maxQueries = Math.max(1, Math.floor(input.maxQueries));
  const language = input.language ?? "all";
  const goal = cleanPhrase(input.goal).slice(0, 300);
  const keywords = cleanKeywords(input.keywords ?? [], maxQueries);
  const intent: PostIntent = JOB_GOAL_PATTERN.test(goal)
    ? "hiring"
    : OFFERING_GOAL_PATTERN.test(goal)
      ? "offering_service"
      : DISCUSSION_GOAL_PATTERN.test(goal)
        ? "discussion"
        : "needs_service";

  const hasWebsiteTopic = WEBSITE_TOPIC_PATTERN.test(goal);
  const hasDeveloperTopic = DEVELOPER_TOPIC_PATTERN.test(goal);
  const genericTopic = extractGenericTopic(goal, keywords);
  const englishGenericTopic = genericTopic
    ? englishTopicVariant(genericTopic)
    : "";
  const topicTerms: string[] =
    hasWebsiteTopic || hasDeveloperTopic
      ? Array.from(
          new Set([
            ...(hasWebsiteTopic ? WEBSITE_TERMS : []),
            ...(hasDeveloperTopic ? DEVELOPER_TERMS : []),
          ]),
        )
      : genericTopic
        ? Array.from(
            new Set([
              genericTopic,
              ...(englishGenericTopic ? [englishGenericTopic] : []),
              ...genericTopic
                .split(/\s+/)
                .filter((word) => word.length >= 3),
              ...(englishGenericTopic
                ? englishGenericTopic
                    .split(/\s+/)
                    .filter((word) => word.length >= 3)
                : []),
              ...topicSynonyms(genericTopic),
              ...(englishGenericTopic
                ? topicSynonyms(englishGenericTopic)
                : []),
            ]),
          )
        : [];
  const topicLabel =
    hasWebsiteTopic && hasDeveloperTopic
      ? "website / web developer"
      : hasWebsiteTopic
        ? "website"
        : hasDeveloperTopic
          ? "web developer"
          : genericTopic || "the topic";

  let candidatePair: CandidatePair;
  if (intent === "hiring") {
    if (hasWebsiteTopic || hasDeveloperTopic) {
      candidatePair = {
        id: [
          "lowongan web developer",
          "loker web developer",
          "dibutuhkan web developer",
          "lowongan website",
          "loker website",
        ],
        en: [
          "hiring web developer",
          "web developer hiring",
          "website developer needed",
          "web developer job",
          "need a web developer",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `lowongan ${genericTopic}`,
          `loker ${genericTopic}`,
          `dibutuhkan ${genericTopic}`,
        ],
        en: [
          `hiring ${englishGenericTopic}`,
          `we are hiring ${englishGenericTopic}`,
          `${englishGenericTopic} job`,
        ],
      };
    } else {
      candidatePair = {
        id: ["lowongan kerja", "loker", "dibutuhkan"],
        en: ["hiring", "we are hiring", "job opening"],
      };
    }
  } else if (intent === "offering_service") {
    if (hasWebsiteTopic) {
      candidatePair = {
        id: [
          "jasa website",
          "jasa pembuatan website",
          "jasa bikin website",
          "bikin website",
          "open jasa website",
        ],
        en: [
          "web design services",
          "website services",
          "open for website projects",
          "freelance web developer",
          "hire me web developer",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `jasa ${genericTopic}`,
          `terima jasa ${genericTopic}`,
          `open jasa ${genericTopic}`,
          `jasa pembuatan ${genericTopic}`,
        ],
        en: [
          `open for ${englishGenericTopic}`,
          `${englishGenericTopic} services`,
          `freelance ${englishGenericTopic}`,
          `hire me ${englishGenericTopic}`,
        ],
      };
    } else {
      candidatePair = {
        id: [
          "jasa website",
          "jasa pembuatan website",
          "jasa desain",
          "terima order",
        ],
        en: ["open for work", "freelance services", "available for projects"],
      };
    }
  } else if (intent === "discussion") {
    if (genericTopic) {
      candidatePair = {
        id: [
          genericTopic,
          `diskusi ${genericTopic}`,
          `bahas ${genericTopic}`,
          `rekomendasi ${genericTopic}`,
        ],
        en: [
          `${englishGenericTopic} discussion`,
          `recommendations for ${englishGenericTopic}`,
          `${englishGenericTopic} opinions`,
        ],
      };
    } else {
      candidatePair = {
        id: [goal || "diskusi"],
        en: [goal || "discussion"],
      };
    }
  } else {
    // needs_service
    if (hasWebsiteTopic) {
      candidatePair = {
        id: [
          "bikinin website",
          "webapp",
          "e-commerce",
          "jasa bikin website",
          "jasa website",
        ],
        en: [
          "need a website",
          "need a web app",
          "looking for web developer",
          "need a web developer",
          "web developer",
        ],
      };
    } else if (hasDeveloperTopic) {
      candidatePair = {
        id: [
          "cari web developer",
          "butuh web developer",
          "jasa web developer",
          "cari developer website",
          "butuh developer aplikasi",
        ],
        en: [
          "looking for web developer",
          "need a web developer",
          "need a website",
          "need a web app",
          "web developer",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `butuh ${genericTopic}`,
          `cari ${genericTopic}`,
          `jasa ${genericTopic}`,
          `jasa pembuatan ${genericTopic}`,
        ],
        en: [
          `need ${englishGenericTopic}`,
          `looking for ${englishGenericTopic}`,
          `${englishGenericTopic} services`,
        ],
      };
    } else {
      candidatePair = {
        id: [
          ...(goal ? [goal.slice(0, 100)] : []),
          "bikinin website",
          "webapp",
          "jasa bikin website",
          "jasa website",
        ],
        en: [
          "need a website",
          "need a web app",
          "looking for web developer",
        ],
      };
    }
  }

  const candidates = selectCandidateQueries(candidatePair, {
    language,
    maxQueries,
    preferIndonesian: isLikelyIndonesianGoal(goal),
  });
  const queries = cleanQueries(candidates, maxQueries, keywords);
  if (queries.length === 0) {
    queries.push(goal.slice(0, 100) || "website");
  }

  const criteria: SearchPlanCriteria = {
    intents: [intent],
    includeKeywords: cleanKeywords(topicTerms, 30),
    excludeKeywords:
      intent === "needs_service"
        ? [
            "lowongan",
            "loker",
            "hiring",
            "we are hiring",
            "job opening",
            "vacancy",
            "rekrutmen",
            "kirim cv",
            "send your cv",
            "join our team",
          ]
        : [],
    relevantOnly: false,
  };

  const summary =
    intent === "hiring"
      ? `Hiring posts related to ${topicLabel}.`
      : intent === "offering_service"
        ? `Authors offering a service related to ${topicLabel}.`
        : intent === "discussion"
          ? `Discussion posts about ${topicLabel}.`
          : `Authors who need a service related to ${topicLabel}.`;

  return {
    summary,
    queries,
    criteria,
    source: "rules",
  };
}

export type RawSearchPlan = {
  summary?: unknown;
  queries?: unknown;
  criteria?: {
    intents?: unknown;
    include_keywords?: unknown;
    exclude_keywords?: unknown;
    relevant_only?: unknown;
  };
};

/**
 * Validates and normalizes the planner's JSON output. Returns null when the
 * plan has no usable query so the caller can fall back to the rules planner.
 */
export function normalizeRawSearchPlan(
  raw: RawSearchPlan,
  options: { maxQueries: number; keywords?: readonly string[] },
): SearchPlan | null {
  const maxQueries = Math.max(1, Math.floor(options.maxQueries));
  const rawQueries = Array.isArray(raw.queries)
    ? raw.queries.filter((item): item is string => typeof item === "string")
    : [];
  const leading = cleanKeywords(options.keywords ?? [], maxQueries);
  const queries = cleanQueries(rawQueries, maxQueries, leading);
  if (queries.length === 0) return null;

  const criteriaRaw =
    raw.criteria && typeof raw.criteria === "object" ? raw.criteria : {};
  const intents = Array.isArray(criteriaRaw.intents)
    ? Array.from(
        new Set(
          criteriaRaw.intents.filter(
            (item): item is PostIntent => isPostIntent(item),
          ),
        ),
      )
    : [];
  const includeKeywords = Array.isArray(criteriaRaw.include_keywords)
    ? cleanKeywords(
        criteriaRaw.include_keywords.filter(
          (item): item is string => typeof item === "string",
        ),
        16,
      )
    : [];
  const excludeKeywords = Array.isArray(criteriaRaw.exclude_keywords)
    ? cleanKeywords(
        criteriaRaw.exclude_keywords.filter(
          (item): item is string => typeof item === "string",
        ),
        12,
      )
    : [];
  const relevantOnly = criteriaRaw.relevant_only === true;
  const summary =
    typeof raw.summary === "string" && cleanPhrase(raw.summary).length >= 3
      ? cleanPhrase(raw.summary).slice(0, 200)
      : "Matched posts based on your goal.";

  return {
    summary,
    queries,
    criteria: {
      intents,
      includeKeywords,
      excludeKeywords,
      relevantOnly,
    },
    source: "ai",
  };
}

/**
 * Keeps AI-generated plans multilingual without discarding their wording:
 * when every query is English-only (or Indonesian-only), mixes in the missing
 * language's phrasings from the deterministic rules plan, staying within the
 * configured query limit. Leading user keywords and criteria are preserved.
 */
export function balancePlanLanguages(
  plan: SearchPlan,
  rulesPlan: SearchPlan,
  goal: string,
  maxQueries: number,
  language: SearchPostLanguage = "all",
  keywords: readonly string[] = [],
): SearchPlan {
  const limit = Math.max(1, Math.floor(maxQueries));
  const queries = plan.queries.slice(0, limit);
  if (queries.length === 0) return plan;

  if (language === "id" || language === "en") {
    const matchesLanguage =
      language === "id"
        ? hasIndonesianQuery
        : (query: string) => !hasIndonesianQuery(query);
    const leadingKeywords = new Set(
      keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean),
    );
    const enforced: string[] = [];
    const seen = new Set<string>();
    const pushQuery = (query: string) => {
      const key = query.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      enforced.push(query);
    };
    for (const query of queries) {
      if (
        leadingKeywords.has(query.trim().toLowerCase()) ||
        matchesLanguage(query)
      ) {
        pushQuery(query);
      }
      if (enforced.length >= limit) break;
    }
    for (const query of rulesPlan.queries) {
      if (enforced.length >= limit) break;
      if (matchesLanguage(query)) pushQuery(query);
    }
    if (enforced.length === 0) {
      for (const query of rulesPlan.queries) {
        if (enforced.length >= limit) break;
        pushQuery(query);
      }
    }
    return enforced.length > 0
      ? { ...plan, queries: enforced.slice(0, limit) }
      : plan;
  }

  const hasIndonesian = queries.some(hasIndonesianQuery);
  const hasEnglish = queries.some((query) => !hasIndonesianQuery(query));

  if (limit === 1) {
    const wantsIndonesian = isLikelyIndonesianGoal(goal);
    if (wantsIndonesian && !hasIndonesian) {
      const replacement = rulesPlan.queries.find(hasIndonesianQuery);
      if (replacement) return { ...plan, queries: [replacement] };
    } else if (!wantsIndonesian && hasIndonesian) {
      const replacement = rulesPlan.queries.find(
        (query) => !hasIndonesianQuery(query),
      );
      if (replacement) return { ...plan, queries: [replacement] };
    }
    return plan;
  }
  if (hasIndonesian && hasEnglish) return plan;

  const missingIndonesian = !hasIndonesian;
  const extras = rulesPlan.queries.filter((query) =>
    missingIndonesian ? hasIndonesianQuery(query) : !hasIndonesianQuery(query),
  );
  if (extras.length === 0) return plan;

  const maxAdded = Math.max(1, Math.ceil(limit / 2));
  const balanced = [...queries];
  let added = 0;
  let replaceIndex = balanced.length - 1;
  for (const extra of extras) {
    if (added >= maxAdded) break;
    if (
      balanced.some(
        (existing) => existing.toLowerCase() === extra.toLowerCase(),
      )
    ) {
      continue;
    }
    if (balanced.length < limit) {
      balanced.push(extra);
    } else if (replaceIndex >= 0) {
      balanced[replaceIndex] = extra;
      replaceIndex -= 1;
    } else {
      break;
    }
    added += 1;
  }
  return added > 0 ? { ...plan, queries: balanced } : plan;
}

/**
 * Ensures an active AI include-keyword filter understands both Indonesian and
 * English wording. Rules-plan keywords are bilingual for known topics, so the
 * missing language's synonyms are mixed in while preserving the AI's wording.
 */
export function balancePlanCriteriaLanguages(
  plan: SearchPlan,
  rulesPlan: SearchPlan,
): SearchPlan {
  const max = 16;
  const current = plan.criteria.includeKeywords;
  if (current.length === 0) return plan;
  const hasIndonesian = current.some(hasIndonesianQuery);
  const hasEnglish = current.some((keyword) => !hasIndonesianQuery(keyword));
  if (hasIndonesian && hasEnglish) return plan;

  const wantIndonesian = !hasIndonesian;
  const extras = rulesPlan.criteria.includeKeywords.filter((keyword) =>
    wantIndonesian ? hasIndonesianQuery(keyword) : !hasIndonesianQuery(keyword),
  );
  if (extras.length === 0) return plan;

  const reserve = Math.min(4, extras.length, max);
  const base = current.slice(0, Math.max(0, max - reserve));
  const merged = cleanKeywords([...base, ...extras], max);
  if (merged.length === current.length) return plan;
  return {
    ...plan,
    criteria: { ...plan.criteria, includeKeywords: merged },
  };
}

/**
 * Effective intent for a stored analysis. Old analyses without `postIntent`
 * are inferred from their category and the post content.
 */
export function inferPostIntent(
  analysis: Pick<
    LeadAnalysisRecord,
    "postIntent" | "classification" | "isRelevant"
  >,
  content: string,
): PostIntent {
  if (analysis.postIntent && isPostIntent(analysis.postIntent)) {
    return analysis.postIntent;
  }
  if (OFFERING_SERVICE_PATTERN.test(content)) return "offering_service";
  if (JOB_POSTING_PATTERN.test(content)) return "hiring";
  switch (analysis.classification) {
    case "Website Development Needed":
    case "Website Redesign Needed":
    case "E-commerce Website Needed":
    case "Web Application Needed":
    case "Looking for Web Developer":
      return "needs_service";
    default:
      break;
  }
  if (
    analysis.classification !== "Not Relevant" &&
    analysis.classification !== "General Business Discussion"
  ) {
    return "needs_service";
  }
  if (NEEDS_SERVICE_PATTERN.test(content) && !DISCOURSE_PATTERN.test(content)) {
    return "needs_service";
  }
  if (analysis.classification === "General Business Discussion") {
    return "discussion";
  }
  return analysis.isRelevant ? "needs_service" : "other";
}

function matchesCriteriaText(
  item: SearchResultItem,
  analysis: LeadAnalysisRecord,
  criteria: SearchPlanCriteria,
): boolean {
  if (criteria.excludeKeywords.length > 0) {
    const content = item.post.content.toLowerCase();
    if (
      criteria.excludeKeywords.some((keyword) =>
        content.includes(keyword.toLowerCase()),
      )
    ) {
      return false;
    }
  }
  if (criteria.includeKeywords.length > 0) {
    const haystack = [
      item.post.content,
      analysis.classification,
      analysis.intent,
      analysis.explanation,
      analysis.businessContext ?? "",
      analysis.requirements.join(" "),
      ...(analysis.topics ?? []),
    ]
      .join(" ")
      .toLowerCase();
    if (
      !criteria.includeKeywords.some((keyword) =>
        haystack.includes(keyword.toLowerCase()),
      )
    ) {
      return false;
    }
  }
  return true;
}

export function matchesSearchItemCriteria(
  item: SearchResultItem,
  criteria: SearchPlanCriteria,
): boolean {
  if (!isPlanCriteriaActive(criteria)) return true;
  if (!item.analysis) {
    // Pending, running, and failed posts stay visible so progress and retries
    // still work; skipped posts cannot be verified against the goal.
    const status =
      item.analysisStatus ?? (item.analysisError ? "failed" : "pending");
    return status !== "skipped";
  }
  const analysis = item.analysis;
  if (criteria.relevantOnly && !analysis.isRelevant) return false;
  if (criteria.intents.length > 0) {
    const intent = inferPostIntent(analysis, item.post.content);
    if (!criteria.intents.includes(intent)) return false;
  }
  return matchesCriteriaText(item, analysis, criteria);
}

export function filterSearchResultsByCriteria(
  items: SearchResultItem[],
  criteria: SearchPlanCriteria,
): SearchResultItem[] {
  if (!isPlanCriteriaActive(criteria)) return items;
  return items.filter((item) => matchesSearchItemCriteria(item, criteria));
}
