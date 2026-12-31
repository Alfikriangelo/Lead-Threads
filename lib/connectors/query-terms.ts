/**
 * Lightweight local query relevance check for connectors whose upstream
 * provider can return loose or collected posts unrelated to the query terms.
 * Matching is evaluated per keyword phrase so one query's generic topic word
 * cannot make every other unrelated post pass.
 */

const QUERY_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "for",
  "to",
  "of",
  "in",
  "on",
  "at",
  "with",
  "by",
  "from",
  "is",
  "are",
  "be",
  "this",
  "that",
  "these",
  "those",
  "need",
  "needs",
  "needed",
  "looking",
  "look",
  "want",
  "wants",
  "searching",
  "search",
  "hire",
  "hiring",
  "help",
  "please",
  "someone",
  "anyone",
  "people",
  "recommendation",
  "recommendations",
  "recommend",
  "rekomendasi",
  "rekomen",
  "saran",
  "jasa",
  "service",
  "services",
  "layanan",
  "pembuatan",
  "bikin",
  "buat",
  "membuat",
  "dibuat",
  "dibuatkan",
  "bikinin",
  "bikinkan",
  "buatin",
  "buatkan",
  "butuh",
  "membutuhkan",
  "perlu",
  "mencari",
  "cari",
  "ingin",
  "mau",
  "pengen",
  "pingin",
  "untuk",
  "dengan",
  "dan",
  "atau",
  "yang",
  "di",
  "ke",
  "dari",
  "ini",
  "itu",
  "para",
  "saya",
  "aku",
  "kami",
  "kita",
  "kamu",
  "anda",
  "professional",
  "profesional",
  "murah",
  "terbaik",
  "best",
  "custom",
  "simple",
  "simpel",
  "company",
  "bisnis",
  "business",
  "usaha",
  "online",
  "digital",
  "solution",
  "solutions",
  "solusi",
  "agency",
  "agensi",
]);

const TOKEN_ALIASES: Record<string, string> = {
  apps: "app",
  application: "app",
  applications: "app",
  aplikasi: "app",
  site: "website",
  sites: "website",
  situs: "website",
  web: "website",
  webpage: "website",
  webpages: "website",
  ecommerce: "commerce",
  developer: "developer",
  developers: "developer",
  pengembang: "developer",
  programmer: "developer",
  programmers: "developer",
  pemrogram: "developer",
  dev: "developer",
  system: "system",
  systems: "system",
  sistem: "system",
  inventory: "inventory",
  inventari: "inventory",
  inventaris: "inventory",
  inventori: "inventory",
  stock: "inventory",
  stocks: "inventory",
  stok: "inventory",
  persediaan: "inventory",
  store: "store",
  stores: "store",
  toko: "store",
  shop: "store",
  shops: "store",
  desain: "design",
  designs: "design",
  kafe: "cafe",
  cafes: "cafe",
  restoran: "restaurant",
  kue: "bakery",
  cake: "bakery",
  cakes: "bakery",
  kasir: "pos",
  cashier: "pos",
  point: "pos",
};

const PHRASE_ALIASES: Array<[RegExp, string]> = [
  [/\bpoint\s+of\s+sale\b/gu, " pos "],
  [/\bweb\s+apps?\b/gu, " web app "],
  [/\bwebapps?\b/gu, " web app "],
  [/\bweb\s+sites?\b/gu, " website "],
  [/\bsitus\s+web\b/gu, " website "],
  [/\bonline\s+store\b/gu, " ecommerce "],
  [/\btoko\s+online\b/gu, " ecommerce "],
];

function normalizeQueryText(text: string): string {
  let normalized = text.toLowerCase().normalize("NFKC");
  for (const [pattern, replacement] of PHRASE_ALIASES) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized;
}

function tokenizeQueryText(text: string): string[] {
  const matches = normalizeQueryText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  return matches.map((raw) => {
    const direct = TOKEN_ALIASES[raw];
    if (direct) return direct;
    const stemmed =
      raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw;
    return TOKEN_ALIASES[stemmed] ?? stemmed;
  });
}

function keywordTerms(keyword: string): string[] {
  const all = Array.from(
    new Set(tokenizeQueryText(keyword).filter((token) => token.length >= 2)),
  );
  const specific = all.filter((token) => !QUERY_STOP_WORDS.has(token));
  return specific.length > 0 ? specific : all;
}

/**
 * Extracts the meaningful terms a post must mention to pass local relevance.
 * Retained for callers that only inspect the pooled term list.
 */
export function collectQueryTerms(keywords: readonly string[]): string[] {
  const all = new Set<string>();
  const specific = new Set<string>();
  for (const keyword of keywords) {
    if (typeof keyword !== "string") continue;
    for (const token of tokenizeQueryText(keyword)) {
      if (token.length < 2) continue;
      all.add(token);
      if (!QUERY_STOP_WORDS.has(token)) specific.add(token);
    }
  }
  return [...(specific.size > 0 ? specific : all)];
}

/**
 * Scores how strongly a post matches a list of keyword phrases. Each phrase is
 * checked independently: 1-2 meaningful terms must all match, while longer
 * phrases require at least two terms (matching the provider's own strict
 * matcher). The returned score grows with the number of matched phrases.
 */
export function scoreQueryRelevance(
  content: string,
  keywords: readonly string[],
): number {
  if (!Array.isArray(keywords) || keywords.length === 0) return 0;
  const tokens = new Set(tokenizeQueryText(content));
  let matchedQueries = 0;
  let bestCoverage = 0;
  for (const keyword of keywords) {
    if (typeof keyword !== "string") continue;
    const terms = keywordTerms(keyword);
    if (terms.length === 0) continue;
    const matched = terms.filter((term) => tokens.has(term)).length;
    const required = terms.length <= 2 ? terms.length : 2;
    if (matched >= required) {
      matchedQueries += 1;
      bestCoverage = Math.max(bestCoverage, matched / terms.length);
    }
  }
  return matchedQueries === 0 ? 0 : matchedQueries + bestCoverage;
}

export function matchesQueryKeywords(
  content: string,
  keywords: readonly string[],
): boolean {
  if (!Array.isArray(keywords) || keywords.length === 0) return true;
  return scoreQueryRelevance(content, keywords) > 0;
}

/**
 * Legacy pooled-term matcher kept for compatibility. New callers should use
 * matchesQueryKeywords / scoreQueryRelevance so each query is matched as a
 * phrase rather than as a union of unrelated tokens.
 */
export function matchesQueryTerms(
  content: string,
  terms: readonly string[],
): boolean {
  if (terms.length === 0) return true;
  const tokens = new Set(tokenizeQueryText(content));
  return terms.some((term) => tokens.has(term));
}
