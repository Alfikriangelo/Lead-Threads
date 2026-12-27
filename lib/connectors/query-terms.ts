/**
 * Lightweight local query relevance check for connectors whose upstream
 * provider can return loose or collected posts unrelated to the query terms.
 * This is intentionally broad enough to keep genuine matches (including
 * bilingual phrasing) while rejecting posts that mention none of the query's
 * meaningful terms.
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
  "web",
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
  webapp: "app",
  webapps: "app",
  aplikasi: "app",
  site: "website",
  sites: "website",
  situs: "website",
  ecommerce: "commerce",
};

function tokenizeQueryText(text: string): string[] {
  const matches =
    text
      .toLowerCase()
      .normalize("NFKC")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return matches.map((raw) => {
    const stemmed =
      raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw;
    return TOKEN_ALIASES[stemmed] ?? stemmed;
  });
}

/**
 * Extracts the meaningful terms a post must mention to pass local relevance.
 * Generic intent words ("need", "jasa", "pembuatan") are ignored when more
 * specific terms exist; if a keyword has only generic words, all of its tokens
 * are kept so filtering stays fail-open for unusual single-word queries.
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

export function matchesQueryTerms(
  content: string,
  terms: readonly string[],
): boolean {
  if (terms.length === 0) return true;
  const tokens = new Set(tokenizeQueryText(content));
  return terms.some((term) => tokens.has(term));
}
