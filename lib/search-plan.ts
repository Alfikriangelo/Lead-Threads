import { detectNonBuyerGuard } from "@/lib/ai/heuristic";
import {
  isPlanCriteriaActive,
  isPostIntent,
  type LeadAnalysisRecord,
  type LearnedPreferences,
  type PostIntent,
  type SearchPlan,
  type SearchPlanCriteria,
  type SearchPostLanguage,
  type SearchResultItem,
} from "@/lib/domain";

export const DEFAULT_PLAN_MAX_QUERIES = 20;

const WEBSITE_TOPIC_PATTERN =
  /\b(website|web site|situs|situs web|situs online|landing page|landing|webapp|web app|web apps|aplikasi|aplikasi web|aplikasi mobile|mobile app|android|ios|web application|webpage|web page|laman web|sistem|online store|toko online|toko daring|olshop|marketplace|e-?commerce|company profile|company website|profil perusahaan|website perusahaan|web perusahaan|web profil|wordpress|shopify|desain web|web design|web development|pengembangan web|jasa website|bikin website|bikinin website|buat website|pembuatan website|platform|dashboard|booking|reservasi|payment gateway|inventory|inventaris|inventori|stok|stock|gudang|warehouse|sku|barcode|purchase order|stock opname|multi[-\s]?(?:harga|price|user|cabang|gudang)|kasir|point of sale|software|erp|crm|otomatisasi|automation|aplikasi custom|sistem custom|aplikasi internal|sistem internal)\b/i;

const INVENTORY_TOPIC_PATTERN =
  /\b(?:inventory|inventaris(?:asi)?|inventori|persediaan(?:\s+barang)?|stok|stock|gudang|warehouse|sku|barcode|qr\s*code|stock\s*opname|stok\s*opname|purchase\s*orders?|batch\s*po|multi[-\s]?(?:harga|price|user|cabang|gudang)|kasir|point\s*of\s*sale|erp|crm|otomatisasi|automation|software\s*custom|aplikasi\s*custom|sistem\s*custom|aplikasi\s*internal|sistem\s*internal|aplikasi\s*kasir|sistem\s*kasir)\b/i;

const DEVELOPER_TOPIC_PATTERN =
  /\b(web developer|developer web|pengembang web|pengembang aplikasi|programmer web|web programmer|dev web|developer|programmer|pemrogram|frontend|front-end|backend|back-end|fullstack|full stack|full-stack|software engineer|software developer|software house|mobile developer|app developer|react developer|nextjs developer|laravel developer|agensi web|web agency|digital agency|freelancer web|web freelancer)\b/i;

const JOB_GOAL_PATTERN =
  /\b(loker|lowongan|lowongan kerja|hiring|rekrutmen|recruitment|vocancy|vacancy|vacancies|job opening|job|posisi|dibutuhkan|we are hiring|we'?re hiring|open recruitment|mencari kandidat|cari kandidat|butuh karyawan|butuh freelancer|membuka lowongan|buka lowongan|rekrut|merekrut|karier|karir|looking for freelancer|need freelancer|cari freelancer)\b/i;

const OFFERING_GOAL_PATTERN =
  /\b(jual jasa|menawarkan jasa|menyediakan jasa|pembuatan website|jasa pembuatan|web development services|website development services|offering service|offers? service|promosi|penyedia jasa|jasa saya|open for work|open commission|open for project|open for hire|open order|open project|menerima order|terima order|menerima proyek|terima proyek|menerima pekerjaan|terima pekerjaan|menerima project|siap mengerjakan|available for freelance|hire me)\b/i;

const DISCUSSION_GOAL_PATTERN =
  /\b(diskusi|diskursus|opini|pendapat|bahas|membahas|trend|tren|berita|news|info tentang|apa itu|how to|tips|tanya|bertanya|tanya dong|sharing|berbagi|pengalaman|review|ulasan|perbandingan|versus|worth it|mending|saran|recommend|curhat)\b/i;

const JOB_POSTING_PATTERN =
  /\b(?:hiring|now hiring|we are hiring|we'?re hiring|job opening|open position|open role|lowongan|loker|vacancy|vacancies|recruitment|rekrutmen|dibutuhkan|dicari|kirim cv|send (?:your )?cv|apply now|apply via|join our team)\b/i;

const OFFERING_SERVICE_PATTERN =
  /\b(?:open for (?:work|project|projects|commission)|open commission|open project|hire me|dm me for|saya (?:buka )?jasa|kami (?:buka )?jasa|menyediakan jasa|menerima jasa|terima jasa|menerima (?:proyek|project|order)|we build (?:websites|web apps|apps)|i build (?:websites|web apps|apps)|freelance (?:web|website|developer|designer) available|available for (?:freelance|projects))\b/i;

const NEEDS_SERVICE_PATTERN =
  /\b(?:butuh|membutuhkan|need|needs|we need|i need|looking for(?: a| an)?|cari|mencari|want|ingin|pengen|pingin|who can help|anyone know|recommend(?:ation|ations)?|rekomendasi|butuh bantuan|butuh freelancer|need freelancer|mencari jasa|help me build|bantu buat|butuh orang|cari orang|minta rekomendasi)\b/i;

const DISCOURSE_PATTERN =
  /^(?:diskusi|apakah|menurut|pendapat|opini|hot take|bahas|membahas|info tentang)\b/i;

/**
 * A buyer-intent query must sound like someone asking for help, not like a
 * provider advertising services or a bare topic noun that mostly matches
 * sellers, catalogs, and advice posts. Used to sanitize AI-planned queries.
 */
const BUYER_QUERY_INTENT_PATTERN =
  /\b(?:need|needs|needed|want|wants|wanting|looking for|searching for|seeking|hire|hiring|who can|anyone know|know any|recommend(?:ation|ations|ed)?|help me|adakah|ada yang bisa|bisa bikin|bisa bikinin|bisa buatkan|bisa bantu|butuh|membutuhkan|perlu|dicari|cari|mencari|carikan|ingin|mau|pengen|pingin|bikinin|bikinkan|buatin|buatkan|dibuatkan|dibikinin|dibuatin|rekomendasi|rekomendasiin)\b/i;

const SELLER_QUERY_PATTERN =
  /\b(?:hire me|dm me|message me|contact me|hubungi (?:saya|kami)|open (?:for )?(?:work|commission|projects?|orders?)|available for (?:work|freelance|projects?)|looking for (?:work|clients?|projects?|customers?)|seeking (?:work|clients?|projects?)|need (?:clients?|work|projects?)|we build|i build|jasa saya|layanan kami|open order|terima (?:order|jasa|proyek)|menerima (?:order|jasa|proyek)|siap (?:menerima|mengerjakan))\b/i;

const JOB_QUERY_PATTERN =
  /\b(?:lowongan|loker|hiring|vacanc(?:y|ies)|job opening|job|rekrutmen|recruitment|career|karir|kirim cv|send (?:your )?cv)\b/i;

export function isBuyerIntentPlan(
  plan: Pick<SearchPlan, "criteria">,
): boolean {
  return (
    plan.criteria.intents.length > 0 &&
    plan.criteria.intents.every((intent) => intent === "needs_service")
  );
}

export function isBuyerIntentQuery(query: string): boolean {
  const cleaned = cleanPhrase(query);
  if (!cleaned) return false;
  if (SELLER_QUERY_PATTERN.test(cleaned) || JOB_QUERY_PATTERN.test(cleaned)) {
    return false;
  }
  return BUYER_QUERY_INTENT_PATTERN.test(cleaned);
}

/**
 * Inventory/stock/POS and custom business-app requests are buyer-intent
 * website leads even when the author never writes "website".
 */
const INVENTORY_TOPIC_QUERY_PATTERN =
  /\b(?:inventory|inventaris(?:asi)?|inventori|persediaan|stok|stock|gudang|warehouse|sku|barcode|purchase\s+orders?|stock\s+opname|stok\s+opname|kasir|point\s+of\s+sale|erp|crm|aplikasi\s+custom|sistem\s+custom|custom\s+(?:app|software|system))\b/i;

/** Bilingual inventory terms added to AI plan criteria when they are missing. */
const INVENTORY_CRITERIA_TERMS = [
  "inventory",
  "inventaris",
  "stok",
  "stock",
  "sku",
  "barcode",
  "aplikasi inventory",
  "sistem stok",
  "stock management",
  "purchase order",
  "stock opname",
  "multi-user",
  "multi-harga",
  "aplikasi kasir",
  "point of sale",
  "erp",
  "crm",
  "otomatisasi",
  "aplikasi custom",
  "sistem custom",
] as const;

/**
 * Ensures a full AI-planned buyer query set still searches for inventory /
 * stock / custom business-app buyers, replacing only tail slots while keeping
 * user keywords and the AI's leading wording intact.
 */
export function ensureInventoryBuyerQueries(
  plan: SearchPlan,
  rulesPlan: SearchPlan,
  maxQueries: number,
  language: SearchPostLanguage = "all",
  keywords: readonly string[] = [],
): SearchPlan {
  if (!isBuyerIntentPlan(plan)) return plan;
  const limit = Math.max(1, Math.floor(maxQueries));
  if (limit < 2) return plan;
  const queries = plan.queries.slice(0, limit);
  if (queries.some((query) => INVENTORY_TOPIC_QUERY_PATTERN.test(query))) {
    return plan;
  }
  const rulesInventory = rulesPlan.queries.filter(
    (query) =>
      isBuyerIntentQuery(query) && INVENTORY_TOPIC_QUERY_PATTERN.test(query),
  );
  if (rulesInventory.length === 0) return plan;
  const matchesLanguage = (query: string) =>
    language === "id"
      ? hasIndonesianQuery(query)
      : language === "en"
        ? !hasIndonesianQuery(query)
        : true;
  const candidates = rulesInventory.filter(matchesLanguage);
  if (candidates.length === 0) return plan;
  const maxAdd = language === "all" && limit >= 8 ? 2 : 1;
  const leadingCount = Math.min(cleanKeywords(keywords, limit).length, queries.length);
  const next = [...queries];
  const seen = new Set(next.map((query) => query.trim().toLowerCase()));
  const injected = new Set<string>();
  let replaceIndex = next.length - 1;
  let added = 0;
  for (const candidate of candidates) {
    if (added >= maxAdd) break;
    const key = candidate.trim().toLowerCase();
    if (seen.has(key)) continue;
    if (next.length < limit) {
      next.push(candidate);
    } else {
      while (
        replaceIndex >= leadingCount &&
        injected.has(next[replaceIndex].trim().toLowerCase())
      ) {
        replaceIndex -= 1;
      }
      if (replaceIndex < leadingCount) break;
      const removedKey = next[replaceIndex].trim().toLowerCase();
      seen.delete(removedKey);
      next[replaceIndex] = candidate;
      replaceIndex -= 1;
    }
    seen.add(key);
    injected.add(key);
    added += 1;
  }
  return added > 0 ? { ...plan, queries: next.slice(0, limit) } : plan;
}

/**
 * Keeps an active AI include-keyword filter from dropping inventory/custom-app
 * buyers that use stock/POS wording instead of the word "website".
 */
export function ensureInventoryCriteria(
  plan: SearchPlan,
  rulesPlan: SearchPlan,
): SearchPlan {
  if (!isBuyerIntentPlan(plan)) return plan;
  const current = plan.criteria.includeKeywords;
  if (current.length === 0) return plan;
  const currentSet = new Set(
    current.map((keyword) => keyword.trim().toLowerCase()),
  );
  const ruleKeywords = new Set(
    rulesPlan.criteria.includeKeywords.map((keyword) => keyword.toLowerCase()),
  );
  const additions = INVENTORY_CRITERIA_TERMS.filter(
    (term) => ruleKeywords.has(term) && !currentSet.has(term),
  ).slice(0, 14);
  if (additions.length === 0) return plan;
  const merged = cleanKeywords(
    [...current, ...additions],
    Math.min(30, Math.max(20, current.length + additions.length)),
  );
  if (merged.length === current.length) return plan;
  return {
    ...plan,
    criteria: { ...plan.criteria, includeKeywords: merged },
  };
}

/** Deterministic generic buyer phrasings used when AI plans omit them. */
export const DEFAULT_GENERIC_BUYER_QUERIES = [
  "butuh website",
  "need a website",
  "bikinin website",
  "looking for web developer",
  "butuh jasa website",
  "need a web app",
  "cari jasa website",
  "website developer needed",
  "butuh aplikasi inventory",
  "need an inventory app",
  "butuh sistem stok",
  "need custom inventory software",
] as const;

function sameQuery(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function prepareGenericCandidates(
  candidates: readonly string[],
  language: SearchPostLanguage,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const cleaned = cleanPhrase(candidate);
    if (!cleaned || !isBuyerIntentQuery(cleaned)) continue;
    if (language === "id" && !hasIndonesianQuery(cleaned)) continue;
    if (language === "en" && hasIndonesianQuery(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

function selectGenericTargets(
  candidates: readonly string[],
  limit: number,
  language: SearchPostLanguage,
): string[] {
  if (candidates.length === 0) return [];
  if (language === "id" || language === "en") return candidates.slice(0, 1);
  const reserve = limit >= 6 ? 2 : 1;
  const firstIndonesian = candidates.find(hasIndonesianQuery);
  const firstEnglish = candidates.find((query) => !hasIndonesianQuery(query));
  const targets: string[] = [];
  const push = (value: string | undefined) => {
    if (!value) return;
    if (targets.some((existing) => sameQuery(existing, value))) return;
    targets.push(value);
  };
  if (reserve >= 2) {
    push(firstIndonesian);
    push(firstEnglish);
  } else {
    push(firstIndonesian ?? firstEnglish);
  }
  for (const candidate of candidates) {
    if (targets.length >= reserve) break;
    push(candidate);
  }
  return targets.slice(0, reserve);
}

/**
 * Guarantees generic buyer-intent queries keep a slot inside the query limit.
 * When the plan is full, the last non-reserved query is replaced so the AI's
 * wording stays first while generic discovery coverage is never crowded out.
 */
export function ensureGenericBuyerQueries(
  queries: readonly string[],
  rawCandidates: readonly string[],
  limit: number,
  language: SearchPostLanguage = "all",
): string[] {
  const safeLimit = Math.max(1, Math.floor(limit));
  const result = queries.slice(0, safeLimit);
  const candidates = prepareGenericCandidates(rawCandidates, language);
  if (candidates.length === 0) return [...result];
  // If the plan already contains any generic buyer phrasing, let the AI's own
  // wording survive instead of forcing additional replacements.
  if (result.some((query) => candidates.some((candidate) => sameQuery(candidate, query)))) {
    return [...result];
  }
  const targets = selectGenericTargets(candidates, safeLimit, language);
  if (targets.length === 0) return [...result];
  const missing = targets.filter(
    (target) => !result.some((query) => sameQuery(query, target)),
  );
  if (missing.length === 0) return [...result];
  let changed = false;
  for (const target of missing) {
    if (result.some((query) => sameQuery(query, target))) continue;
    if (result.length < safeLimit) {
      result.push(target);
      changed = true;
      continue;
    }
    let replaceIndex = -1;
    for (let index = result.length - 1; index >= 0; index -= 1) {
      if (!targets.some((reserved) => sameQuery(reserved, result[index]))) {
        replaceIndex = index;
        break;
      }
    }
    if (replaceIndex >= 0) {
      result[replaceIndex] = target;
      changed = true;
    }
  }
  return changed ? result : [...result];
}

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
  "sebagai",
  "menjadi",
  "jadi",
  "bidang",
  "bagian",
  "role",
  "as",
  "bantuin",
  "tolongin",
]);

const WEBSITE_TERMS = [
  "website",
  "web site",
  "situs",
  "situs web",
  "situs online",
  "webapp",
  "web app",
  "aplikasi",
  "aplikasi mobile",
  "mobile app",
  "sistem",
  "aplikasi web",
  "web application",
  "inventory",
  "inventaris",
  "inventori",
  "inventory management",
  "aplikasi inventory",
  "sistem inventory",
  "aplikasi inventaris",
  "sistem inventaris",
  "aplikasi stok",
  "sistem stok",
  "manajemen stok",
  "stok",
  "stock",
  "stock management",
  "gudang",
  "warehouse",
  "sku",
  "barcode",
  "scan barcode",
  "purchase order",
  "batch po",
  "stock opname",
  "stok opname",
  "multi-user",
  "multi-harga",
  "multi-price",
  "multi-cabang",
  "notifikasi stok",
  "laporan stok",
  "aplikasi kasir",
  "sistem kasir",
  "point of sale",
  "erp",
  "crm",
  "otomatisasi",
  "automation",
  "software custom",
  "aplikasi custom",
  "sistem custom",
  "landing page",
  "webpage",
  "web page",
  "laman web",
  "online store",
  "toko online",
  "toko daring",
  "olshop",
  "marketplace",
  "ecommerce",
  "e-commerce",
  "company profile",
  "profil perusahaan",
  "website perusahaan",
  "company website",
  "web perusahaan",
  "web profil",
  "wordpress",
  "shopify",
  "web design",
  "desain web",
  "web development",
  "pengembangan web",
  "pembuatan website",
  "jasa pembuatan website",
  "jasa website",
  "bikin website",
  "bikinin website",
  "buat website",
  "platform",
  "dashboard",
  "booking",
  "reservasi",
  "payment gateway",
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
  "software house",
  "mobile developer",
  "app developer",
  "react developer",
  "nextjs developer",
  "laravel developer",
  "agensi web",
  "web agency",
  "digital agency",
  "freelancer web",
  "web freelancer",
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
  website: ["situs", "web"],
  web: ["website", "situs"],
  toko: ["store", "shop"],
  store: ["toko"],
  shop: ["toko"],
  usaha: ["business", "umkm"],
  bisnis: ["business"],
  business: ["bisnis", "usaha"],
  perusahaan: ["company"],
  company: ["perusahaan"],
  produk: ["product"],
  product: ["produk"],
  layanan: ["service", "services"],
  service: ["layanan", "jasa"],
  services: ["layanan", "jasa"],
  aplikasi: ["application", "app"],
  app: ["aplikasi"],
  application: ["aplikasi"],
  sistem: ["system"],
  system: ["sistem"],
  pengembang: ["developer"],
  developer: ["pengembang"],
  pemrogram: ["programmer"],
  programmer: ["pemrogram"],
  pemasaran: ["marketing"],
  marketing: ["pemasaran"],
  konten: ["content"],
  content: ["konten"],
  iklan: ["ads", "advertising"],
  review: ["ulasan"],
  ulasan: ["review"],
  harga: ["price", "pricing"],
  price: ["harga"],
  foto: ["photo", "fotografi", "photography"],
  photo: ["foto"],
  fotografi: ["photography"],
  kafe: ["cafe", "coffee shop"],
  cafe: ["kafe"],
  restoran: ["restaurant"],
  restaurant: ["restoran"],
  kue: ["cake", "bakery"],
  bakery: ["kue", "toko kue"],
  kuliner: ["culinary", "food"],
  makanan: ["food"],
  minuman: ["drink", "beverage"],
  pernikahan: ["wedding"],
  wedding: ["pernikahan"],
  fashion: ["fesyen"],
  fesyen: ["fashion"],
  baju: ["clothing", "apparel"],
  sepatu: ["shoes"],
  mebel: ["furniture"],
  properti: ["property"],
  property: ["properti"],
  rumah: ["house", "home"],
  pendidikan: ["education"],
  education: ["pendidikan"],
  kursus: ["course"],
  sekolah: ["school"],
  kampus: ["campus", "university"],
  kesehatan: ["health"],
  health: ["kesehatan"],
  klinik: ["clinic"],
  dokter: ["doctor"],
  apotek: ["pharmacy"],
  bengkel: ["workshop"],
  laundry: ["laundry"],
  katering: ["catering"],
  wisata: ["travel", "tourism"],
  travel: ["wisata"],
  tourism: ["wisata"],
  hotel: ["penginapan"],
  acara: ["event"],
  event: ["acara"],
  undangan: ["invitation"],
  invitation: ["undangan"],
  grafis: ["graphics"],
  logo: ["logo", "branding"],
  video: ["video"],
  musik: ["music"],
  inventory: ["stok", "inventaris", "inventori", "stock", "gudang"],
  inventaris: ["inventory", "stok", "stock"],
  inventori: ["inventory", "stok", "stock"],
  stok: ["stock", "inventory"],
  stock: ["stok", "inventory"],
  gudang: ["warehouse", "stok"],
  warehouse: ["gudang", "stok"],
  sku: ["sku", "kode barang"],
  barcode: ["barcode", "scan barcode"],
  kasir: ["cashier", "pos", "point of sale"],
  pos: ["kasir", "point of sale"],
  otomatisasi: ["automation"],
  automation: ["otomatisasi"],
  persediaan: ["inventory", "stok"],
  admin: ["administrator", "administrasi"],
  administrasi: ["administration", "admin"],
  akuntansi: ["accounting"],
  accounting: ["akuntansi"],
  keuangan: ["finance"],
  finance: ["keuangan"],
  penulis: ["writer", "copywriter"],
  writer: ["penulis"],
  asisten: ["assistant"],
  assistant: ["asisten"],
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
  kue: "cake",
  bakery: "bakery",
  kuliner: "culinary",
  makanan: "food",
  minuman: "beverage",
  baju: "clothing",
  sepatu: "shoes",
  mebel: "furniture",
  rumah: "house",
  apartemen: "apartment",
  tanah: "land",
  perusahaan: "company",
  karyawan: "employee",
  kandidat: "candidate",
  lowongan: "job vacancy",
  loker: "job vacancy",
  jasa: "services",
  proyek: "project",
  pekerjaan: "job",
  penginapan: "hotel",
  perjalanan: "travel",
  tiket: "ticket",
  kendaraan: "vehicle",
  mobil: "car",
  motor: "motorcycle",
  elektronik: "electronics",
  gadget: "gadget",
  game: "game",
  edukasi: "education",
  pelatihan: "training",
  komunitas: "community",
  organisasi: "organization",
  sponsor: "sponsor",
  donasi: "donation",
  laporan: "report",
  analitik: "analytics",
  otomatisasi: "automation",
  inventory: "inventory",
  inventaris: "inventory",
  inventori: "inventory",
  stok: "stock",
  stock: "stock",
  gudang: "warehouse",
  sku: "sku",
  barcode: "barcode",
  kasir: "POS",
  persediaan: "inventory",
  barang: "item",
  admin: "admin",
  administrasi: "administration",
  akuntansi: "accounting",
  keuangan: "finance",
  penulis: "writer",
  asisten: "assistant",
};

const TOPIC_ENGLISH_PHRASES: Record<string, string> = {
  "desain logo": "logo design",
  "desain grafis": "graphic design",
  "desain web": "web design",
  "aplikasi web": "web application",
  "aplikasi mobile": "mobile app",
  "toko online": "online store",
  "situs web": "website",
  "situs online": "online site",
  "profil perusahaan": "company profile",
  "jasa website": "website services",
  "jasa pembuatan website": "website development services",
  "pembuatan website": "website development",
  "pengembang web": "web developer",
  "agensi web": "web agency",
  "jasa desain": "design services",
  "toko kue": "bakery",
  "rumah makan": "restaurant",
  "social media": "social media",
  "aplikasi inventory": "inventory app",
  "aplikasi inventaris": "inventory app",
  "sistem inventory": "inventory system",
  "aplikasi stok": "stock management app",
  "sistem stok": "stock management system",
  "manajemen stok": "stock management",
  "aplikasi gudang": "warehouse management app",
  "aplikasi kasir": "POS app",
  "sistem kasir": "POS system",
  "stock opname": "stock opname",
  "aplikasi custom": "custom app",
  "sistem custom": "custom system",
  "software custom": "custom software",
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
  /\b(butuh|membutuhkan|perlu|jasa|bikin|bikinin|buat|buatin|pembuatan|cari|mencari|carikan|lowongan|loker|dibutuhkan|situs|toko|aplikasi|webapp|sistem|desain|untuk|yang|dengan|terima|menerima|perusahaan|layanan|jual|promo|bahas|diskusi|pendapat|rekomendasi|rekomendasiin|karyawan|kandidat|proyek|pekerjaan|kue|warung|umkm|ukm|usaha|bisnis|kafe|rumah|kantor|sekolah|kampus|klinik|apotek|bengkel|laundry|katering|pernikahan|undangan|makanan|minuman|baju|sepatu|mebel|properti|tanah|masakan|laman|olshop|toko daring|e-commerce|online|murah|cepat|profesional|terpercaya|berkualitas|siap|bantu|tolong|minta|ingin|mau|pengen|pingin|sedang|lagi|orang|para|bisa|tidak|belum|sudah|dari|dan|atau|di|ke|saya|aku|kami|kita|adalah|untuk|dengan|kalau|jika|biar|supaya|inventaris|inventori|stok|gudang|kasir|persediaan|otomatisasi|multi-harga|multi-cabang)\b/i;

const INDONESIAN_GOAL_MARKER =
  /\b(saya|aku|kami|kita|ingin|mau|pengen|pingin|cari|mencari|butuh|membutuhkan|perlu|yang|untuk|dengan|aplikasi|desain|pembuatan|jasa|bisnis|usaha|pelanggan|klien|lowongan|loker|dibutuhkan|toko|situs|buat|bikin|dan|atau|dari|ke|di|para|orang|sedang|lagi|kue|warung|umkm|ukm|kafe|rumah|kantor|sekolah|kampus|klinik|apotek|bengkel|laundry|katering|pernikahan|undangan|makanan|minuman|baju|sepatu|mebel|properti|masakan|laman|olshop|online|murah|cepat|profesional|terpercaya|berkualitas|rekomendasi|sarankan|saran|minta|tolong|bantu|bisa|tidak|belum|sudah|kalau|jika|biar|supaya|karyawan|kandidat|proyek|pekerjaan|perusahaan|layanan|produk|usaha|bisnis|inventaris|inventori|stok|gudang|kasir|persediaan|otomatisasi)\b/i;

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

function cleanKeywords(values: readonly string[], max = 20): string[] {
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
  return cleanKeywords(keywords ?? [], 20);
}

function rotateListDeterministically<T>(
  items: readonly T[],
  rotationSeed: number | undefined,
  salt = 0,
): T[] {
  if (items.length <= 1) return [...items];
  if (rotationSeed === undefined || !Number.isFinite(rotationSeed)) {
    return [...items];
  }
  const seed = Math.trunc(rotationSeed) + salt;
  const shift = ((seed % items.length) + items.length) % items.length;
  if (shift === 0) return [...items];
  return [...items.slice(shift), ...items.slice(0, shift)];
}

/** Rotates a final query list deterministically for seeded scheduled runs. */
export function rotateQueriesDeterministically(
  queries: readonly string[],
  rotationSeed: number | undefined,
): string[] {
  return rotateListDeterministically(queries, rotationSeed, 0);
}

const GOAL_QUALIFIER_IGNORE = new Set([
  ...STOP_WORDS,
  "pemilik",
  "owner",
  "pembeli",
  "buyer",
  "buyers",
  "bisnis",
  "business",
  "usaha",
  "umkm",
  "ukm",
  "brand",
  "merek",
  "perusahaan",
  "company",
  "baru",
  "lama",
  "kecil",
  "besar",
]);

const SERVICE_CORE_WORDS = new Set([
  "web",
  "website",
  "situs",
  "site",
  "webapp",
  "webapps",
  "aplikasi",
  "app",
  "apps",
  "application",
  "mobile",
  "sistem",
  "system",
  "software",
  "inventory",
  "inventaris",
  "inventori",
  "stok",
  "stock",
  "gudang",
  "warehouse",
  "sku",
  "barcode",
  "kasir",
  "pos",
  "erp",
  "crm",
  "developer",
  "developers",
  "programmer",
  "pengembang",
  "pemrogram",
  "frontend",
  "backend",
  "fullstack",
  "jasa",
  "layanan",
  "service",
  "services",
  "pembuatan",
  "bikin",
  "buat",
  "dibuat",
  "dibuatkan",
  "landing",
  "page",
  "company",
  "profile",
]);

/**
 * Extracts concrete niche, audience, or location words from the goal (for
 * example "toko kue" and "bandung") so website/developer plans do not lose
 * them behind generic "butuh website" queries.
 */
export function extractGoalQualifiers(goal: string): string[] {
  const words = cleanPhrase(goal.toLowerCase()).match(/[\p{L}\p{N}]+/gu) ?? [];
  const qualifiers: string[] = [];
  for (const word of words) {
    if (word.length < 3) continue;
    if (GOAL_QUALIFIER_IGNORE.has(word)) continue;
    if (SERVICE_CORE_WORDS.has(word)) continue;
    if (qualifiers.includes(word)) continue;
    qualifiers.push(word);
    if (qualifiers.length >= 4) break;
  }
  return qualifiers;
}

function addQualifierQueries(
  queries: readonly string[],
  qualifiers: readonly string[],
  options: {
    maxQueries: number;
    language: SearchPostLanguage;
    leadingCount: number;
    service: string;
    englishService: string;
  },
): string[] {
  const qualifierPhrase = qualifiers.join(" ");
  const englishQualifiers = englishTopicVariant(qualifierPhrase);
  const targeted: string[] = [];
  if (options.language !== "en") {
    targeted.push(`butuh ${options.service} untuk ${qualifierPhrase}`);
  }
  if (options.language !== "id") {
    targeted.push(`need ${options.englishService} for ${englishQualifiers}`);
  }
  if (targeted.length === 0) return [...queries];
  if (options.maxQueries === 1) return [targeted[0]];
  const result = queries.slice(0, options.maxQueries);
  const seen = new Set(result.map((query) => query.toLowerCase()));
  let replaceIndex = result.length - 1;
  for (const query of targeted) {
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    if (result.length < options.maxQueries) {
      result.push(query);
      seen.add(key);
      continue;
    }
    while (replaceIndex >= options.leadingCount) {
      result[replaceIndex] = query;
      seen.add(key);
      replaceIndex -= 1;
      break;
    }
  }
  return result;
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
    rotationSeed?: number;
    /** Surfaces one inventory/custom-app query when budget allows. */
    promoteInventory?: boolean;
  },
): string[] {
  const {
    language,
    maxQueries,
    preferIndonesian,
    rotationSeed,
    promoteInventory,
  } = options;
  const id = rotateListDeterministically(pair.id, rotationSeed, 0);
  const en = rotateListDeterministically(pair.en, rotationSeed, 1);
  if (language === "id") return id.slice(0, maxQueries);
  if (language === "en") return en.slice(0, maxQueries);
  if (maxQueries <= 1) return preferIndonesian ? id.slice(0, 1) : en.slice(0, 1);
  const order = Array.from(
    { length: Math.max(id.length, en.length) },
    (_, index) => index,
  );
  const inventoryIndex = promoteInventory
    ? id.findIndex((query) => INVENTORY_TOPIC_QUERY_PATTERN.test(query))
    : -1;
  if (maxQueries >= 8 && inventoryIndex >= 3 && inventoryIndex < order.length) {
    const [promoted] = order.splice(inventoryIndex, 1);
    order.splice(3, 0, promoted);
  }
  const result: string[] = [];
  for (const index of order) {
    if (result.length >= maxQueries) break;
    const first = preferIndonesian ? id[index] : en[index];
    const second = preferIndonesian ? en[index] : id[index];
    if (first) result.push(first);
    if (result.length < maxQueries && second) result.push(second);
  }
  return result;
}

const LEARNED_PLAN_MAX_TERMS = 10;

function normalizeLearnedPlanTerm(value: unknown, maxLength = 60): string {
  if (typeof value !== "string") return "";
  return cleanPhrase(value)
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, maxLength)
    .trim();
}

function signalMatchesText(text: string, signal: string): boolean {
  const needle = cleanPhrase(signal).toLowerCase();
  if (!needle) return false;
  const haystack = ` ${cleanPhrase(text).toLowerCase()} `;
  return haystack.includes(` ${needle} `);
}

function learnedQueriesForTerm(
  term: string,
  intent: string,
  language: SearchPostLanguage,
): string[] {
  const forms: { id: string[]; en: string[] } =
    intent === "hiring"
      ? {
          id: [`lowongan ${term}`, `loker ${term}`, `butuh ${term}`],
          en: [`hiring ${term}`, `${term} job`, `looking for ${term}`],
        }
      : intent === "offering_service"
        ? {
            id: [`jasa ${term}`, `bikin ${term}`],
            en: [`${term} services`, `freelance ${term}`],
          }
        : intent === "discussion"
          ? {
              id: [`diskusi ${term}`, `rekomendasi ${term}`],
              en: [`${term} discussion`, `recommendations for ${term}`],
            }
          : {
              id: [`butuh ${term}`, `cari ${term}`],
              en: [`need ${term}`, `looking for ${term}`],
            };
  if (language === "id") return forms.id;
  if (language === "en") return forms.en;
  return forms.id.flatMap((query, index) => [
    query,
    ...(forms.en[index] ? [forms.en[index]] : []),
  ]);
}

/**
 * Personalizes a search plan with deterministic signals learned from the
 * user's Relevant / Not relevant feedback. Only adds buyer/intent-compatible
 * learned queries and criteria terms, skips suppressed signals, and never
 * removes the goal's base buyer/language/inventory safeguards.
 */
export function applyLearnedPreferencesToPlan(
  plan: SearchPlan,
  preferences: LearnedPreferences | null | undefined,
  options: { maxQueries: number; language: SearchPostLanguage },
): SearchPlan {
  if (!preferences) return plan;
  const maxQueries = Math.max(1, Math.floor(options.maxQueries));
  const language = options.language;
  const suppressedSignals = [
    ...preferences.suppressedKeywords,
    ...preferences.suppressedTopics,
  ]
    .map((term) => normalizeLearnedPlanTerm(term))
    .filter(Boolean);
  const seenTerms = new Set<string>();
  const preferredTerms: string[] = [];
  for (const raw of [...preferences.preferredTopics, ...preferences.preferredKeywords]) {
    const term = normalizeLearnedPlanTerm(raw);
    if (term.length < 2 || seenTerms.has(term)) continue;
    if (
      suppressedSignals.some(
        (signal) =>
          signalMatchesText(term, signal) || signalMatchesText(signal, term),
      )
    ) {
      continue;
    }
    seenTerms.add(term);
    preferredTerms.push(term);
  }
  if (preferredTerms.length === 0) return plan;

  const intent = plan.criteria.intents.includes("needs_service")
    ? "needs_service"
    : plan.criteria.intents[0] ?? "needs_service";
  const generated = cleanQueries(
    preferredTerms
      .slice(0, LEARNED_PLAN_MAX_TERMS)
      .flatMap((term) => learnedQueriesForTerm(term, intent, language)),
    Math.max(maxQueries * 2, 8),
  );
  const existingQueries = new Set(
    plan.queries.map((query) => query.toLowerCase()),
  );
  const freshLearned = generated.filter(
    (query) => !existingQueries.has(query.toLowerCase()),
  );
  const slotCap = Math.min(5, Math.max(1, Math.floor((maxQueries + 2) / 3)));
  const limitedLearned = freshLearned.slice(0, slotCap);
  let queries = [...plan.queries];
  if (limitedLearned.length > 0 && maxQueries >= 2) {
    const headCount =
      maxQueries >= 4
        ? Math.min(2, plan.queries.length)
        : Math.min(1, plan.queries.length);
    const next = [...plan.queries.slice(0, headCount), ...limitedLearned];
    const seen = new Set(next.map((query) => query.toLowerCase()));
    for (const query of plan.queries.slice(headCount)) {
      if (next.length >= maxQueries) break;
      const key = query.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(query);
    }
    queries = next.slice(0, maxQueries);
  }

  // Keep an active include-keyword filter when adding learned terms: an empty
  // filter means "any topic", so seeding it with learned terms would narrow
  // unrelated valid goal matches instead of personalizing them.
  const includeKeywords = [...plan.criteria.includeKeywords];
  if (includeKeywords.length > 0) {
    const seenInclude = new Set(
      includeKeywords.map((keyword) => keyword.toLowerCase()),
    );
    let addedIncludeKeywords = 0;
    for (const term of preferredTerms) {
      if (addedIncludeKeywords >= LEARNED_PLAN_MAX_TERMS) break;
      const key = term.toLowerCase();
      if (seenInclude.has(key)) continue;
      seenInclude.add(key);
      includeKeywords.push(term);
      addedIncludeKeywords += 1;
    }
  }

  return {
    ...plan,
    queries,
    criteria: {
      ...plan.criteria,
      includeKeywords,
    },
  };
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
  rotationSeed?: number;
  preferences?: LearnedPreferences | null;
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

  const hasInventoryTopic = INVENTORY_TOPIC_PATTERN.test(goal);
  const hasWebsiteTopic =
    WEBSITE_TOPIC_PATTERN.test(goal) || hasInventoryTopic;
  const hasDeveloperTopic = DEVELOPER_TOPIC_PATTERN.test(goal);
  const genericTopic = extractGenericTopic(goal, keywords);
  const englishGenericTopic = genericTopic
    ? englishTopicVariant(genericTopic)
    : "";
  const inventoryTerms = hasInventoryTopic
    ? Array.from(
        new Set([
          genericTopic && genericTopic.length <= 40 ? genericTopic : "",
          ...(englishGenericTopic && englishGenericTopic.length <= 40
            ? [englishGenericTopic]
            : []),
          ...WEBSITE_TERMS.filter((term) =>
            /inventaris|inventori|inventory|stok|stock|gudang|warehouse|sku|barcode|purchase order|stock opname|multi-|kasir|point of sale|erp|crm|otomatisasi|automation|persediaan|aplikasi custom|sistem custom|software custom/.test(
              term,
            ),
          ),
        ]),
      ).filter(Boolean)
    : [];
  const topicTerms: string[] =
    hasWebsiteTopic || hasDeveloperTopic
      ? Array.from(
          new Set([
            ...inventoryTerms,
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
    hasInventoryTopic
      ? "inventory / custom business app"
      : hasWebsiteTopic && hasDeveloperTopic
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
          "butuh web developer",
          "dicari web developer",
          "lowongan pembuatan website",
          "lowongan frontend developer",
          "lowongan fullstack developer",
          "cari kandidat web developer",
          "open recruitment web developer",
          "lowongan web developer remote",
          "loker frontend developer",
          "loker backend developer",
          "loker fullstack developer",
          "dibutuhkan programmer website",
          "lowongan developer aplikasi",
          "lowongan web designer",
          "loker software developer",
        ],
        en: [
          "hiring web developer",
          "web developer hiring",
          "website developer needed",
          "web developer job",
          "need a web developer",
          "we are hiring web developer",
          "looking for web developer",
          "web developer wanted",
          "frontend developer job",
          "fullstack developer needed",
          "remote web developer job",
          "open web developer position",
          "hiring frontend developer",
          "hiring backend developer",
          "hiring fullstack developer",
          "hiring website developer",
          "web developer vacancy",
          "software developer hiring",
          "remote web developer hiring",
          "web designer hiring",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `lowongan ${genericTopic}`,
          `loker ${genericTopic}`,
          `dibutuhkan ${genericTopic}`,
          `butuh ${genericTopic}`,
          `dicari ${genericTopic}`,
          `cari kandidat ${genericTopic}`,
          `lowongan kerja ${genericTopic}`,
          `loker kerja ${genericTopic}`,
          `lowongan ${genericTopic} remote`,
          `lowongan ${genericTopic} terbaru`,
          `open recruitment ${genericTopic}`,
          `rekrutmen ${genericTopic}`,
          `hiring ${genericTopic}`,
          `cari ${genericTopic}`,
          `mencari ${genericTopic}`,
          `butuh tenaga ${genericTopic}`,
          `lowongan staff ${genericTopic}`,
          `lowongan freelance ${genericTopic}`,
          `loker ${genericTopic} jakarta`,
          `lowongan ${genericTopic} bandung`,
        ],
        en: [
          `hiring ${englishGenericTopic}`,
          `we are hiring ${englishGenericTopic}`,
          `${englishGenericTopic} job`,
          `${englishGenericTopic} hiring`,
          `looking for ${englishGenericTopic}`,
          `${englishGenericTopic} wanted`,
          `${englishGenericTopic} position`,
          `${englishGenericTopic} vacancy`,
          `${englishGenericTopic} opening`,
          `remote ${englishGenericTopic} job`,
          `${englishGenericTopic} recruitment`,
          `need ${englishGenericTopic}`,
          `seeking ${englishGenericTopic}`,
          `${englishGenericTopic} role`,
          `${englishGenericTopic} career`,
          `${englishGenericTopic} freelance`,
          `${englishGenericTopic} specialist wanted`,
          `${englishGenericTopic} needed`,
          `open ${englishGenericTopic} position`,
          `join our team ${englishGenericTopic}`,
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
          "terima jasa website",
          "jasa web design",
          "jasa landing page",
          "jasa toko online",
          "jasa develop website",
          "website development services",
          "pembuatan website",
          "jasa pembuatan web",
          "jasa bikin landing page",
          "jasa pembuatan toko online",
          "jasa aplikasi web",
          "jasa pembuatan aplikasi",
          "jasa web developer",
          "jasa redesign website",
          "jasa pembuatan company profile",
        ],
        en: [
          "web design services",
          "website services",
          "open for website projects",
          "freelance web developer",
          "hire me web developer",
          "website development services",
          "custom website builder",
          "open commission website",
          "landing page designer",
          "ecommerce store developer",
          "ecommerce website services",
          "website designer available",
          "website redesign services",
          "web app development services",
          "custom web app development",
          "ecommerce development services",
          "landing page design services",
          "website maintenance services",
          "web developer for hire",
          "freelance website developer",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `jasa ${genericTopic}`,
          `terima jasa ${genericTopic}`,
          `open jasa ${genericTopic}`,
          `jasa pembuatan ${genericTopic}`,
          `jasa ${genericTopic} murah`,
          `bikin ${genericTopic}`,
          `pembuatan ${genericTopic}`,
          `layanan ${genericTopic}`,
          `jasa ${genericTopic} profesional`,
          `jasa ${genericTopic} terpercaya`,
          `jasa ${genericTopic} custom`,
          `jasa ${genericTopic} online`,
          `jasa ${genericTopic} untuk usaha`,
          `jasa ${genericTopic} untuk toko`,
          `jasa ${genericTopic} berkualitas`,
          `jasa ${genericTopic} cepat`,
          `jasa ${genericTopic} jakarta`,
          `jasa ${genericTopic} bandung`,
          `vendor ${genericTopic}`,
          `penyedia jasa ${genericTopic}`,
        ],
        en: [
          `open for ${englishGenericTopic}`,
          `${englishGenericTopic} services`,
          `freelance ${englishGenericTopic}`,
          `hire me ${englishGenericTopic}`,
          `${englishGenericTopic} designer`,
          `${englishGenericTopic} services available`,
          `do you need ${englishGenericTopic}`,
          `${englishGenericTopic} commission open`,
          `${englishGenericTopic} agency`,
          `${englishGenericTopic} expert`,
          `${englishGenericTopic} specialist`,
          `${englishGenericTopic} consultant`,
          `${englishGenericTopic} provider`,
          `${englishGenericTopic} company`,
          `${englishGenericTopic} studio`,
          `${englishGenericTopic} for business`,
          `${englishGenericTopic} for small business`,
          `${englishGenericTopic} custom`,
          `${englishGenericTopic} online`,
          `${englishGenericTopic} professional`,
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
          `tanya ${genericTopic}`,
          `pengalaman ${genericTopic}`,
          `tips ${genericTopic}`,
          `opini ${genericTopic}`,
          `menurut kalian ${genericTopic}`,
          `pendapat ${genericTopic}`,
          `review ${genericTopic}`,
          `perbandingan ${genericTopic}`,
          `cara ${genericTopic}`,
          `belajar ${genericTopic}`,
          `info ${genericTopic}`,
          `sharing ${genericTopic}`,
          `pengalaman pakai ${genericTopic}`,
          `worth it ${genericTopic}`,
          `rekomendasi ${genericTopic} terbaik`,
          `diskusi soal ${genericTopic}`,
        ],
        en: [
          `${englishGenericTopic} discussion`,
          `recommendations for ${englishGenericTopic}`,
          `${englishGenericTopic} opinions`,
          `tips for ${englishGenericTopic}`,
          `${englishGenericTopic} experience`,
          `anyone recommend ${englishGenericTopic}`,
          `${englishGenericTopic} review`,
          `${englishGenericTopic} comparison`,
          `${englishGenericTopic} advice`,
          `thoughts on ${englishGenericTopic}`,
          `how to ${englishGenericTopic}`,
          `learn ${englishGenericTopic}`,
          `${englishGenericTopic} guide`,
          `${englishGenericTopic} best practices`,
          `is ${englishGenericTopic} worth it`,
          `${englishGenericTopic} pros and cons`,
          `${englishGenericTopic} questions`,
          `${englishGenericTopic} help`,
          `discussion about ${englishGenericTopic}`,
          `${englishGenericTopic} recommendations`,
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
    if (hasInventoryTopic) {
      candidatePair = {
        id: [
          "butuh aplikasi inventory",
          "butuh aplikasi inventory custom",
          "cari jasa pembuatan aplikasi inventory",
          "butuh sistem inventory",
          "butuh aplikasi stok",
          "butuh sistem stok barang",
          "butuh aplikasi gudang",
          "butuh software inventory",
          "bikinin aplikasi inventory",
          "butuh aplikasi kasir dan stok",
          "butuh aplikasi custom",
          "butuh otomatisasi stok",
          "butuh aplikasi inventory untuk toko",
          "butuh sistem inventory barang",
          "butuh aplikasi stok barang",
          "butuh aplikasi inventory barcode",
          "butuh aplikasi inventory multi cabang",
          "butuh aplikasi inventory laporan",
          "butuh aplikasi inventory real time",
          "butuh aplikasi inventory sederhana",
        ],
        en: [
          "need an inventory app",
          "need custom inventory software",
          "need inventory management system",
          "looking for inventory app developer",
          "need a stock management system",
          "need warehouse management system",
          "need inventory app with barcode",
          "inventory app developer needed",
          "looking for custom software developer",
          "need a custom business app",
          "need custom app developer",
          "need stock automation",
          "need inventory app for small business",
          "need inventory management software",
          "need stock management app",
          "need inventory tracking system",
          "need inventory app with reports",
          "need multi branch inventory system",
          "need custom inventory app",
          "need inventory system for warehouse",
        ],
      };
    } else if (hasWebsiteTopic) {
      candidatePair = {
        id: [
          "bikinin website",
          "butuh website",
          "cari jasa website",
          "butuh jasa website",
          "butuh dibuatkan website",
          "butuh aplikasi inventory",
          "butuh sistem stok",
          "butuh aplikasi custom",
          "butuh laporan stok",
          "butuh aplikasi kasir",
          "butuh landing page",
          "butuh company profile",
          "cari web developer",
          "butuh web developer",
          "cari jasa landing page",
          "butuh website untuk bisnis",
          "cari jasa pembuatan website",
          "butuh jasa pembuatan website",
          "mau dibuatkan website",
          "butuh website custom",
        ],
        en: [
          "need a website",
          "need a web app",
          "looking for web developer",
          "need a web developer",
          "website developer needed",
          "need an inventory app",
          "need custom inventory software",
          "need a stock management system",
          "need a custom web app",
          "need custom app developer",
          "need website for business",
          "looking for website developer",
          "custom website needed",
          "need a landing page",
          "looking for web designer",
          "need a company profile",
          "need website for my business",
          "need a custom website",
          "need website developer",
          "need a professional website",
        ],
      };
    } else if (hasDeveloperTopic) {
      candidatePair = {
        id: [
          "cari web developer",
          "butuh web developer",
          "butuh jasa web developer",
          "cari developer website",
          "butuh developer aplikasi",
          "butuh programmer",
          "cari programmer website",
          "butuh dibuatkan aplikasi",
          "butuh frontend developer",
          "cari fullstack developer",
          "butuh jasa programmer",
          "cari jasa pembuatan aplikasi",
          "butuh developer web",
          "butuh jasa web developer",
          "cari web developer freelance",
          "butuh programmer website",
          "butuh jasa pembuatan web",
          "cari developer aplikasi",
          "butuh tim developer",
          "butuh jasa pembuatan sistem",
        ],
        en: [
          "looking for web developer",
          "need a web developer",
          "need a website",
          "need a web app",
          "need a website developer",
          "hire web developer",
          "looking for website developer",
          "need a programmer",
          "frontend developer needed",
          "fullstack developer needed",
          "need a freelance web developer",
          "need a website programmer",
          "looking for a programmer",
          "need a developer for my website",
          "need a web developer for my project",
          "looking for a software developer",
          "need a full stack developer",
          "need a frontend developer",
          "need a backend developer",
          "hire a web developer",
        ],
      };
    } else if (genericTopic) {
      candidatePair = {
        id: [
          `butuh ${genericTopic}`,
          `cari ${genericTopic}`,
          `butuh jasa ${genericTopic}`,
          `cari jasa ${genericTopic}`,
          `rekomendasi ${genericTopic}`,
          `butuh dibuatkan ${genericTopic}`,
          `butuh bantuan ${genericTopic}`,
          `mencari ${genericTopic}`,
          `butuh ${genericTopic} custom`,
          `cari pembuat ${genericTopic}`,
          `butuh ${genericTopic} untuk bisnis`,
          `butuh jasa pembuatan ${genericTopic}`,
          `cari jasa pembuatan ${genericTopic}`,
          `butuh ${genericTopic} profesional`,
          `butuh vendor ${genericTopic}`,
          `cari penyedia ${genericTopic}`,
          `butuh ${genericTopic} untuk usaha`,
          `butuh ${genericTopic} untuk toko`,
          `ingin ${genericTopic}`,
          `butuh konsultasi ${genericTopic}`,
        ],
        en: [
          `need ${englishGenericTopic}`,
          `looking for ${englishGenericTopic}`,
          `need a ${englishGenericTopic}`,
          `hire ${englishGenericTopic}`,
          `${englishGenericTopic} needed`,
          `recommendation for ${englishGenericTopic}`,
          `anyone know ${englishGenericTopic}`,
          `who can help with ${englishGenericTopic}`,
          `need ${englishGenericTopic} services`,
          `need custom ${englishGenericTopic}`,
          `looking for ${englishGenericTopic} services`,
          `need help with ${englishGenericTopic}`,
          `need ${englishGenericTopic} for business`,
          `need ${englishGenericTopic} for my business`,
          `looking for ${englishGenericTopic} provider`,
          `need a professional ${englishGenericTopic}`,
          `need ${englishGenericTopic} expert`,
          `need ${englishGenericTopic} company`,
          `need ${englishGenericTopic} for my shop`,
          `want ${englishGenericTopic}`,
        ],
      };
    } else {
      candidatePair = {
        id: [
          ...(goal ? [goal.slice(0, 100)] : []),
          "bikinin website",
          "butuh website",
          "cari jasa website",
          "butuh landing page",
          "butuh web developer",
        ],
        en: [
          "need a website",
          "need a web app",
          "looking for web developer",
          "need a landing page",
        ],
      };
    }
  }

  const candidates = selectCandidateQueries(candidatePair, {
    language,
    maxQueries,
    preferIndonesian: isLikelyIndonesianGoal(goal),
    rotationSeed: input.rotationSeed,
    promoteInventory:
      intent === "needs_service" && hasWebsiteTopic && !hasInventoryTopic,
  });
  let queries = cleanQueries(candidates, maxQueries, keywords);
  if (queries.length === 0) {
    queries.push(goal.slice(0, 100) || "website");
  }
  const qualifiers =
    intent === "needs_service" &&
    (hasWebsiteTopic || hasDeveloperTopic || hasInventoryTopic)
      ? extractGoalQualifiers(goal)
      : [];
  if (qualifiers.length > 0) {
    queries = addQualifierQueries(queries, qualifiers, {
      maxQueries,
      language,
      leadingCount: cleanKeywords(input.keywords ?? [], maxQueries).length,
      service: hasInventoryTopic
        ? "aplikasi inventory"
        : hasWebsiteTopic
          ? "website"
          : "web developer",
      englishService: hasInventoryTopic
        ? "inventory app"
        : hasWebsiteTopic
          ? "website"
          : "web developer",
    });
  }
  const qualifierTerms =
    qualifiers.length > 0
      ? [
          qualifiers.join(" "),
          englishTopicVariant(qualifiers.join(" ")),
          ...qualifiers,
        ]
      : [];

  const criteria: SearchPlanCriteria = {
    intents: [intent],
    includeKeywords: cleanKeywords([...qualifierTerms, ...topicTerms], 90),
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

  return applyLearnedPreferencesToPlan(
    {
      summary,
      queries,
      criteria,
      source: "rules",
    },
    input.preferences,
    {
      maxQueries,
      language,
    },
  );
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
  options: {
    maxQueries: number;
    keywords?: readonly string[];
    language?: SearchPostLanguage;
    /** Rules-plan queries used as the generic buyer-intent safety net. */
    genericQueries?: readonly string[];
  },
): SearchPlan | null {
  const maxQueries = Math.max(1, Math.floor(options.maxQueries));
  const rawQueries = Array.isArray(raw.queries)
    ? raw.queries.filter((item): item is string => typeof item === "string")
    : [];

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
  const buyerPlan =
    intents.length > 0 && intents.every((intent) => intent === "needs_service");
  const usableRawQueries = buyerPlan
    ? rawQueries.filter(isBuyerIntentQuery)
    : rawQueries;
  const leading = cleanKeywords(options.keywords ?? [], maxQueries);
  let queries = cleanQueries(usableRawQueries, maxQueries, leading);
  if (queries.length === 0) return null;
  if (buyerPlan && queries.length >= maxQueries) {
    queries = ensureGenericBuyerQueries(
      queries,
      options.genericQueries && options.genericQueries.length > 0
        ? options.genericQueries
        : DEFAULT_GENERIC_BUYER_QUERIES,
      maxQueries,
      options.language ?? "all",
    );
  }
  const includeKeywords = Array.isArray(criteriaRaw.include_keywords)
    ? cleanKeywords(
        criteriaRaw.include_keywords.filter(
          (item): item is string => typeof item === "string",
        ),
        24,
      )
    : [];
  const excludeKeywords = Array.isArray(criteriaRaw.exclude_keywords)
    ? cleanKeywords(
        criteriaRaw.exclude_keywords.filter(
          (item): item is string => typeof item === "string",
        ),
        16,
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
  const buyerPlan = isBuyerIntentPlan(plan);
  const genericCandidates = buyerPlan
    ? rulesPlan.queries.filter(isBuyerIntentQuery)
    : [];
  const finalizeQueries = (nextQueries: string[]): string[] =>
    buyerPlan
      ? ensureGenericBuyerQueries(
          nextQueries,
          genericCandidates,
          limit,
          language,
        )
      : nextQueries;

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
      if (buyerPlan && !isBuyerIntentQuery(query)) continue;
      if (matchesLanguage(query)) pushQuery(query);
    }
    if (enforced.length === 0) {
      for (const query of rulesPlan.queries) {
        if (enforced.length >= limit) break;
        if (buyerPlan && !isBuyerIntentQuery(query)) continue;
        pushQuery(query);
      }
    }
    return enforced.length > 0
      ? { ...plan, queries: finalizeQueries(enforced.slice(0, limit)) }
      : plan;
  }

  const hasIndonesian = queries.some(hasIndonesianQuery);
  const hasEnglish = queries.some((query) => !hasIndonesianQuery(query));

  if (limit === 1) {
    const wantsIndonesian = isLikelyIndonesianGoal(goal);
    if (wantsIndonesian && !hasIndonesian) {
      const replacement = rulesPlan.queries.find(hasIndonesianQuery);
      if (replacement) {
        return {
          ...plan,
          queries: finalizeQueries([replacement]),
        };
      }
    } else if (!wantsIndonesian && hasIndonesian) {
      const replacement = rulesPlan.queries.find(
        (query) => !hasIndonesianQuery(query),
      );
      if (replacement) {
        return {
          ...plan,
          queries: finalizeQueries([replacement]),
        };
      }
    }
    return buyerPlan
      ? { ...plan, queries: finalizeQueries(queries) }
      : plan;
  }
  if (hasIndonesian && hasEnglish) {
    return buyerPlan
      ? { ...plan, queries: finalizeQueries(queries) }
      : plan;
  }

  const missingIndonesian = !hasIndonesian;
  const extras = rulesPlan.queries.filter(
    (query) =>
      (missingIndonesian ? hasIndonesianQuery(query) : !hasIndonesianQuery(query)) &&
      (!buyerPlan || isBuyerIntentQuery(query)),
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
  return added > 0
    ? { ...plan, queries: finalizeQueries(balanced) }
    : buyerPlan
      ? { ...plan, queries: finalizeQueries(queries) }
      : plan;
}

/**
 * Restores the query fan-out for buyer plans when the AI proposed fewer usable
 * buyer-intent queries than the configured maximum. Only buyer-intent rules
 * phrasings in the selected post language are added, deduplicated against the
 * AI wording so its phrasing stays first.
 */
export function topUpBuyerPlanQueries(
  plan: SearchPlan,
  rulesPlan: SearchPlan,
  maxQueries: number,
  language: SearchPostLanguage = "all",
): SearchPlan {
  if (!isBuyerIntentPlan(plan)) return plan;
  const limit = Math.max(1, Math.floor(maxQueries));
  const queries = plan.queries.slice(0, limit);
  const seen = new Set(queries.map((query) => query.trim().toLowerCase()));
  const matchesLanguage = (query: string) =>
    language === "id"
      ? hasIndonesianQuery(query)
      : language === "en"
        ? !hasIndonesianQuery(query)
        : true;
  let added = 0;
  for (const query of rulesPlan.queries) {
    if (queries.length >= limit) break;
    if (!isBuyerIntentQuery(query) || !matchesLanguage(query)) continue;
    const key = query.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    queries.push(query);
    added += 1;
  }
  const finalQueries = ensureGenericBuyerQueries(
    queries,
    rulesPlan.queries.filter(isBuyerIntentQuery),
    limit,
    language,
  );
  const changed =
    added > 0 || finalQueries.some((query, index) => query !== queries[index]);
  return changed ? { ...plan, queries: finalQueries } : plan;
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
  const max = 24;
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
      ...(Array.isArray(analysis.requirements) ? analysis.requirements : []),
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
  const wantsBuyers = criteria.intents.includes("needs_service");
  if (wantsBuyers && detectNonBuyerGuard(item.post.content)) {
    // Safety net for stored analyses produced before non-buyer guards existed:
    // provider ads, informational posts, and discussions must never satisfy a
    // buyer-lead goal or be auto-contacted by the scheduled scheduler.
    return false;
  }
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
