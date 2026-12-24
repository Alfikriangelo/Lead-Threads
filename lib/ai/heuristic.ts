import {
  computeLeadScore,
  priorityFromScore,
  type LeadCategory,
  type PostIntent,
} from "@/lib/domain";
import type { AiAnalysis } from "./schema";

export type AnalyzeInput = {
  content: string;
  authorIdentifier?: string | null;
  publishedAt?: string | null;
};

type CategoryMatch = {
  category: LeadCategory;
  matched: string[];
  hesitant: boolean;
};

const NEGATIVE_NEED =
  /\b(don'?t|do not|doesn'?t|does not|never|tidak|nggak|ngga|enggak|gak|ga|belum)\s+(?:really\s+|benar-benar\s+|terlalu\s+)?(?:need|needs|perlu|butuh|membutuhkan)\b[^.!?]{0,70}\b(website|web site|site|situs|situs web|landing page|web app|aplikasi web)\b/i;

const REDESIGN =
  /\b(redesign|redesigning|redesain|revamp|refresh|remake|rombak|overhaul|perbarui|perbaharui|ganti tampilan|ubah tampilan)\b/i;

const WEBSITE_TERM =
  /\b(website|web site|landing page|company profile|profil perusahaan|webpage|web page|laman web|halaman web|wordpress site|situs wordpress|product catalog|katalog produk|web presence|situs(?: web)?)\b/i;

const ECOMMERCE =
  /\b(e-?commerce|online store|online shop|toko online|toko daring|olshop|lapak online|jualan online|jual online|berjualan online|sell(?:ing)? online|shopify|woocommerce|checkout|product catalog|katalog produk|marketplace)\b/i;

const WEB_APP =
  /\b(web app|web application|aplikasi web|saas|dashboard|booking system|sistem booking|sistem reservasi|sistem pemesanan|sistem informasi|sistem internal|aplikasi internal|member portal|member area|members area|membership area|client portal|portal klien|internal (?:web )?app|inventory (?:system|app)|sistem inventaris|aplikasi inventaris|purchase orders|visit reports|point of sale|aplikasi kasir|sistem kasir|pos|kasir|erp|crm|aplikasi absensi|sistem absensi|booking online)\b/i;

const DEVELOPER_NEED =
  /\b(?:looking for|looking to hire|hiring|need|need to hire|searching for|recommend(?:ations?)? for|can anyone recommend|does anyone know|anyone know|know a|butuh|membutuhkan|perlu|cari|mencari|sedang cari|lagi cari|rekomendasi|minta rekomendasi)\b[^.!?]{0,60}\b(?:web developer|developer|pengembang web|pengembang aplikasi|programmer|pemrogram|freelancer|dev team|tim developer|dev shop|software developer|software engineer|web programmer|programmer web)\b/i;

const NEED_THEN_WEBSITE =
  /\b(?:need|needs|need help|looking for|looking to|want|wants|searching for|hire|hiring|recommend(?:ations?)? for|anyone know(?: a| any)?|is there anyone|who can|who should we talk to|butuh|membutuhkan|perlu|mau|ingin|pengen|pingin|cari|mencari|carikan|bikin|bikinin|bikinkan|buatkan)\b[^.!?]{0,70}\b(?:website|web site|landing page|company profile|profil perusahaan|webpage|web page|wordpress site|situs wordpress|situs|situs web|laman web|halaman web|aplikasi web|web app|toko online|online store)\b/i;

const WEBSITE_THEN_NEED =
  /\b(?:website|web site|landing page|site|situs|situs web|web app|aplikasi web)\b[^.!?]{0,50}\b(?:needs?|looking for|help us|help me|butuh|membutuhkan|perlu|perlu dibuat|perlu dibuatkan|minta dibuatkan|minta bikin|mau dibuatkan|ingin dibuatkan|pengen dibuatkan|sedang dicari|dicari)\b/i;

const BUSINESS_TERMS =
  /\b(business|businesses|startup|company|brand|marketing|sales|customers?|seo|ads|social media|content|freelanc\w*|agency|client|clients|pricing|price|project|shopify|store|website|landing page|app|product|service|services|design|bisnis|usaha|umkm|perusahaan|merek|pemasaran|penjualan|pelanggan|klien|iklan|promosi|konten|agensi|proyek|produk|layanan|jasa|toko|warung|kafe|cafe|restoran|restaurant|klinik|bengkel|salon|studio|platform|aplikasi|situs|desain|organisasi|komunitas|sekolah|kampus)\b/i;

const HESITATION =
  /\b(thinking about|not sure|worth it|for now|maybe|considering|explain the difference|change my mind|just curious|probably|belum yakin|masih ragu|ragu|pertimbangkan|mempertimbangkan|pikir-pikir|mikir|tanya dulu|tanya-tanya|penasaran|ingin tahu|mau tahu)\b/i;

const NEGATIVE_DEV_ACTIVITY =
  /\b(finally shipped|we shipped|just shipped|i built|we built|my side project|learned a lot|baru saja rilis|sudah rilis|baru rilis|baru saja launch|baru launch|proyek sampingan|side project|akhirnya rilis|akhirnya jadi juga)\b/i;

const STRONG_NEED =
  /\b(need|needs|looking for|looking to|hiring|want|wants|searching for|recommend(?:ations?)? for|who can help|who should we talk to|please dm|dm me|drop your portfolio|is there anyone|butuh|membutuhkan|perlu|mencari|cari|ingin|mau|pengen|pingin|rekomendasi|minta rekomendasi|bisa bantu|ada yang bisa|lowongan|loker|dibutuhkan|dicari|kirim cv)\b/i;

const URGENCY =
  /\b(?:asap|secepatnya|segera|urgent|this month|next month|this week|next week|start early|start asap|end of january|deadline|timeline|launch(?:ing)?|rilis|bulan ini|bulan depan|minggu ini|minggu depan|akhir bulan|awal bulan|akhir tahun|target|sebelum (?:lebaran|hari raya|natal|tahun baru|bulan|akhir)|dibutuhkan segera|butuh cepat|by (?:january|february|march|april|may|june|july|august|september|october|november|december)|before (?:our|the|next))\b|\b\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:weeks?|months?|days?|minggu|bulan|hari)\b/gi;

const BUDGET =
  /\b(?:budget|anggaran|price|pricing|harga|tarif|biaya|idr|rp|juta|ribuan?|jt|rb|million|usd|pay|bayar|quote|penawaran|cost|approved|disetujui|cash|transfer|dp)\b|\$/gi;

const CONCRETE_DETAIL =
  /\b(?:\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:pages?|halaman|weeks?|minggu|months?|bulan|days?|hari|branches|cabang|users|pengguna|beta users|million|juta|idr)|payment gateway|midtrans|xendit|qris|booking form|form booking|reservation form|form reservasi|form pemesanan|appointment reminders?|pengingat (?:janji|booking|reservasi)|offline mode|mode offline|figma|dashboard|billing|login|checkout|keranjang|variants|varian|vouchers|voucher|tracking page|halaman tracking|multilingual|multi bahasa|multibahasa|portfolio|portofolio|cms|migration|migrasi|reminders?|pengingat|inventory|inventaris|purchase orders|whatsapp|product catalog|katalog produk|company profile|profil perusahaan|project gallery|galeri proyek|menu|location map|peta lokasi|ongkir|pengiriman|pembayaran|payment|notifikasi|notification|laporan|report|integrasi|integration|otentikasi|barcode|struk|receipt|langganan|subscription)\b/gi;

function extractRequirements(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of text.matchAll(CONCRETE_DETAIL)) {
    const value = match[0].replace(/\s+/g, " ").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(
      value.length > 120 ? `${value.slice(0, 117).trimEnd()}...` : value,
    );
    if (result.length >= 8) break;
  }
  return result;
}

const OPPORTUNITY_CUE =
  /\b(any recommendations?|anyone|recommend\w*|who can help|who should we talk to|dm me|drop your portfolio|is there anyone|please only recommend|can anyone|where do i start|rekomendasi|rekomen|saran|bisa bantu|boleh bantu|hubungi|kontak|share pengalaman|menurut)\b|\?/gi;

function matchCount(text: string, pattern: RegExp): number {
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  return Array.from(text.matchAll(regex)).length;
}

function detectCategory(text: string): CategoryMatch {
  const hesitant = HESITATION.test(text);
  const discourse = DISCOURSE_PATTERN.test(text);

  if (NEGATIVE_NEED.test(text)) {
    return { category: "Not Relevant", matched: ["explicitly says a website is not needed"], hesitant };
  }

  const redesign = REDESIGN.exec(text);
  if (
    redesign &&
    !discourse &&
    WEBSITE_TERM.test(text) &&
    !NEGATIVE_DEV_ACTIVITY.test(text)
  ) {
    return {
      category: "Website Redesign Needed",
      matched: [`mentions "${redesign[0].toLowerCase()}"`, "references an existing website"],
      hesitant,
    };
  }

  const ecommerce = !discourse ? ECOMMERCE.exec(text) : null;
  if (
    ecommerce &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    (STRONG_NEED.test(text) ||
      /\b(want to|wants to|opening an|move to|moving to|start selling|selling online|rebuild)\b/i.test(text))
  ) {
    return {
      category: "E-commerce Website Needed",
      matched: [`mentions "${ecommerce[0].toLowerCase()}"`],
      hesitant,
    };
  }

  const webApp = !discourse ? WEB_APP.exec(text) : null;
  if (
    webApp &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    (STRONG_NEED.test(text) ||
      /\b(build|building|launching|custom|our booking system|falling apart|on excel|spreadsheets|want)\b/i.test(text))
  ) {
    return {
      category: "Web Application Needed",
      matched: [`mentions "${webApp[0].toLowerCase()}"`],
      hesitant,
    };
  }

  if (!discourse && DEVELOPER_NEED.test(text) && !NEGATIVE_DEV_ACTIVITY.test(text)) {
    return {
      category: "Looking for Web Developer",
      matched: ["asks for or is hiring a developer"],
      hesitant,
    };
  }

  const websiteNeed =
    !discourse &&
    (NEED_THEN_WEBSITE.test(text) || WEBSITE_THEN_NEED.test(text));
  if (websiteNeed && !NEGATIVE_DEV_ACTIVITY.test(text)) {
    return {
      category: "Website Development Needed",
      matched: ["states a need for a website or landing page"],
      hesitant,
    };
  }

  if (BUSINESS_TERMS.test(text)) {
    return {
      category: "General Business Discussion",
      matched: ["business or web discussion without a direct request"],
      hesitant,
    };
  }

  return {
    category: "Not Relevant",
    matched: ["no website development need detected"],
    hesitant,
  };
}

const JOB_POSTING_PATTERN =
  /\b(?:hiring|now hiring|we are hiring|job opening|open position|open role|lowongan|loker|vacancy|vacancies|recruitment|rekrutmen|merekrut|dibutuhkan|dicari|butuh karyawan|mencari kandidat|cari kandidat|membuka lowongan|buka lowongan|kirim cv|send (?:your )?cv|apply now|apply via|join our team|bergabung dengan tim)\b/i;

const OFFERING_SERVICE_PATTERN =
  /\b(?:open for (?:work|project|projects|commission|hire)|open commission|hire me|dm me for|saya (?:buka )?jasa|kami (?:buka )?jasa|(?:saya|kami|kita) (?:menyediakan|menawarkan|membuka) jasa|menyediakan jasa|menerima jasa|terima jasa|menerima (?:order|pesanan|proyek|pembuatan)|terima (?:order|pesanan|proyek|pembuatan)|we build (?:websites|web apps|apps)|i build (?:websites|web apps|apps)|freelance (?:web|website|developer|designer) available)\b/i;

const NEEDS_SERVICE_PATTERN =
  /\b(?:butuh|membutuhkan|need|needs|looking for|cari|mencari|want|ingin|pengen|who can help|anyone know|recommend(?:ation|ations)?|rekomendasi|butuh bantuan|minta rekomendasi)\b/i;

const DISCOURSE_PATTERN =
  /^(?:diskusi|apakah|menurut|pendapat|opini|hot take|bahas|membahas|info tentang)\b/i;

const DEVELOPER_TERM =
  /\b(web developer|developer web|dev web|developer|pengembang web|pengembang aplikasi|programmer|programmer web|web programmer|pemrogram|software engineer|software developer|frontend|front-end|backend|back-end|full stack|fullstack|full-stack|tim developer|software house|agensi web)\b/i;

const INTENT_BY_CATEGORY: Record<LeadCategory, string> = {
  "Website Development Needed": "Needs a new website built",
  "Website Redesign Needed": "Wants to redesign or revamp an existing website",
  "E-commerce Website Needed": "Needs an e-commerce website or online store",
  "Web Application Needed": "Needs a custom web application built",
  "Looking for Web Developer": "Looking to hire a web developer or freelancer",
  "General Business Discussion":
    "General business or website discussion without a direct buying request",
  "Not Relevant": "No website development opportunity detected",
};

function intentLabelFor(
  category: LeadCategory,
  text: string,
): string {
  if (category === "Website Development Needed" && /\blanding page\b/i.test(text)) {
    return "Needs a new landing page built";
  }
  return INTENT_BY_CATEGORY[category];
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function detectPostIntent(
  text: string,
  category: LeadCategory,
): PostIntent {
  if (OFFERING_SERVICE_PATTERN.test(text)) return "offering_service";
  if (JOB_POSTING_PATTERN.test(text)) return "hiring";
  if (category !== "Not Relevant" && category !== "General Business Discussion") {
    return "needs_service";
  }
  if (!DISCOURSE_PATTERN.test(text)) {
    if (NEEDS_SERVICE_PATTERN.test(text)) return "needs_service";
    if (/\bjasa\b/i.test(text)) return "offering_service";
  }
  if (category === "General Business Discussion") return "discussion";
  return "other";
}

function detectTopics(text: string): string[] {
  const topics: string[] = [];
  if (WEBSITE_TERM.test(text) || NEED_THEN_WEBSITE.test(text)) {
    topics.push("website");
  }
  if (ECOMMERCE.test(text)) topics.push("ecommerce");
  if (WEB_APP.test(text)) topics.push("web app");
  if (DEVELOPER_TERM.test(text) || DEVELOPER_NEED.test(text)) {
    topics.push("web developer");
  }
  if (JOB_POSTING_PATTERN.test(text)) topics.push("job opening");
  if (/\b(logo|desain logo|logo design)\b/i.test(text)) {
    topics.push("logo design");
  }
  if (/\b(desain grafis|graphic design)\b/i.test(text)) {
    topics.push("graphic design");
  }
  if (
    /\b(seo|digital marketing|pemasaran digital|iklan online|social media|media sosial|sosmed|instagram|tiktok)\b/i.test(
      text,
    )
  ) {
    topics.push("digital marketing");
  }
  return Array.from(new Set(topics)).slice(0, 6);
}

export function analyzeHeuristic(input: AnalyzeInput): AiAnalysis {
  const text = input.content
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2014\u2013]/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
  const detection = detectCategory(text);
  const category = detection.category;
  const isRelevant =
    category !== "Not Relevant" && category !== "General Business Discussion";

  const matched = [...detection.matched];
  const urgencyCount = matchCount(text, URGENCY);
  const budgetCount = matchCount(text, BUDGET);
  const detailCount = matchCount(text, CONCRETE_DETAIL);
  const opportunityCount = matchCount(text, OPPORTUNITY_CUE);
  const hasStrongNeed = STRONG_NEED.test(text);

  if (hasStrongNeed) matched.push("uses explicit need or hiring language");
  if (urgencyCount > 0) matched.push("mentions timeline or urgency");
  if (budgetCount > 0) matched.push("mentions budget or pricing");
  if (detailCount > 0) matched.push("includes concrete project details");
  if (opportunityCount > 0) matched.push("invites recommendations or replies");

  let intentScore: number;
  let relevanceScore: number;
  let specificityScore: number;
  let opportunityScore: number;

  if (!isRelevant) {
    const general = category === "General Business Discussion";
    intentScore = general ? 26 : 5;
    relevanceScore = general ? 38 : 10;
    specificityScore = general ? clamp(22 + detailCount * 4) : 12;
    opportunityScore = general ? 18 : 5;
  } else {
    const baseIntent =
      category === "Looking for Web Developer"
        ? 66
        : category === "Website Redesign Needed" ||
            category === "E-commerce Website Needed" ||
            category === "Web Application Needed" ||
            category === "Website Development Needed"
          ? 72
          : 60;
    const baseRelevance =
      category === "Looking for Web Developer" ? 78 : 84;

    intentScore =
      baseIntent +
      (hasStrongNeed ? 8 : 0) +
      Math.min(8, urgencyCount * 4) +
      Math.min(6, budgetCount * 3) -
      (detection.hesitant ? 18 : 0);
    relevanceScore =
      baseRelevance +
      (hasStrongNeed ? 4 : 0) +
      Math.min(6, detailCount * 3) -
      (detection.hesitant ? 12 : 0);
    specificityScore =
      38 + Math.min(18, Math.floor(text.length / 12)) + Math.min(20, detailCount * 6) + Math.min(8, budgetCount * 4);
    opportunityScore =
      48 +
      Math.min(16, opportunityCount * 5) +
      Math.min(12, urgencyCount * 4) +
      Math.min(10, budgetCount * 4) +
      (hasStrongNeed ? 6 : 0) -
      (detection.hesitant ? 15 : 0);
  }

  intentScore = clamp(intentScore);
  relevanceScore = clamp(relevanceScore);
  specificityScore = clamp(specificityScore);
  opportunityScore = clamp(opportunityScore);

  const score = computeLeadScore({
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
  });
  const priority = isRelevant ? priorityFromScore(score) : "Low";
  const intent = intentLabelFor(category, text);
  const requirements = isRelevant ? extractRequirements(text) : [];
  const businessContext = isRelevant
    ? category === "Looking for Web Developer"
      ? "The author is looking for help with a web project."
      : `The author describes a need related to ${category.toLowerCase()}.`
    : null;

  if (detection.hesitant) matched.push("shows hesitation or early-stage interest");
  if (matched.length === 1 && !isRelevant) {
    matched.push("scores stay low across intent and opportunity");
  }

  const explanation = isRelevant
    ? `Demo heuristic: ${matched.join("; ")}. Weighted score ${score}/100, so priority is ${priority}.`
    : category === "General Business Discussion"
      ? `Demo heuristic: ${matched.join("; ")}. It reads as a general discussion rather than an active buying signal.`
      : `Demo heuristic: ${matched.join("; ")}. No clear website development need is present.`;

  return {
    isRelevant,
    classification: category,
    postIntent: detectPostIntent(text, category),
    topics: detectTopics(text),
    intent,
    businessContext,
    requirements,
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
    score: isRelevant ? score : Math.min(score, 49),
    priority,
    explanation,
    suggestedReply: isRelevant ? generateHeuristicReply({ category, input }) : null,
  };
}

const REPLY_TEMPLATES: Record<LeadCategory, string> = {
  "Website Development Needed":
    "Happy to help with the new website. We can walk through the pages you need, a realistic timeline, and budget before any commitment. Would you like to share a bit more about your goals and must-have features?",
  "Website Redesign Needed":
    "Happy to help with the redesign. We usually start by reviewing what is slowing the current site down and what needs to be easier to update, then propose a clear scope and timeline. Would you like to share the current link and your priorities?",
  "E-commerce Website Needed":
    "Happy to help with the online store. We can map out the product catalog, checkout, and payment or shipping options you mentioned, then suggest a practical launch plan. What products and payment methods do you want to support first?",
  "Web Application Needed":
    "Happy to help build the web application. We can start with the core workflows and user roles you described, then agree on a phased timeline so something useful ships early. Could you share which features are must-haves for version one?",
  "Looking for Web Developer":
    "Happy to help with this project. We can review the scope, timeline, and budget, and I can share relevant work before you decide. What is the best way to get the details over?",
  "General Business Discussion":
    "Happy to help if you decide to take this further. We can talk through options and give you a straightforward view of scope, timeline, and budget.",
  "Not Relevant":
    "Happy to help if you ever need a website or web application built. Feel free to reach out whenever it is useful.",
};

const REPLY_TEMPLATES_ID: Record<LeadCategory, string> = {
  "Website Development Needed":
    "Halo, siap bantu untuk website barunya. Kita bisa bahas halaman yang dibutuhkan, perkiraan timeline, dan budget dulu sebelum lanjut. Boleh ceritakan tujuan dan fitur yang wajib ada?",
  "Website Redesign Needed":
    "Halo, siap bantu untuk redesign-nya. Kami biasanya mulai dengan melihat apa yang membuat website sekarang lambat atau sulit diubah, lalu menyusun scope dan timeline yang jelas. Boleh share link website dan prioritas utamanya?",
  "E-commerce Website Needed":
    "Halo, siap bantu untuk toko online-nya. Kita bisa petakan katalog produk, checkout, serta opsi pembayaran dan pengiriman yang disebutkan, lalu buat rencana peluncuran yang realistis. Produk apa dan metode pembayaran apa yang ingin didukung lebih dulu?",
  "Web Application Needed":
    "Halo, siap bantu membangun aplikasi web-nya. Kita bisa mulai dari alur kerja inti dan peran pengguna yang disebutkan, lalu sepakati timeline bertahap agar versi awal cepat dipakai. Fitur apa saja yang wajib ada di versi pertama?",
  "Looking for Web Developer":
    "Halo, siap bantu untuk proyek ini. Kita bisa bahas scope, timeline, dan budget dulu, lalu saya kirim contoh pekerjaan yang relevan sebelum Anda memutuskan. Apa cara terbaik untuk diskusi detailnya?",
  "General Business Discussion":
    "Halo, siap bantu kalau mau dibahas lebih lanjut. Kita bisa bahas opsi, scope, timeline, dan budget secara gamblang tanpa komitmen.",
  "Not Relevant":
    "Halo, siap bantu kapan pun butuh website atau aplikasi web. Silakan hubungi kalau ada yang bisa dibantu.",
};

const INDONESIAN_TEXT_MARKER =
  /\b(yang|dan|untuk|dengan|saya|aku|kami|kita|butuh|membutuhkan|ingin|mau|pengen|tidak|gak|nggak|enggak|belum|bisa|ada|di|ke|dari|ini|itu|jasa|bisnis|usaha|toko|harga|biaya|pembuatan|bikin|buat|rekomendasi|cari|mencari|lowongan|loker|kirim|dong|kak|min|nya)\b/i;

function looksIndonesian(text: string): boolean {
  return INDONESIAN_TEXT_MARKER.test(text);
}

export function generateHeuristicReply(input: {
  category: LeadCategory;
  input: AnalyzeInput;
}): string {
  const handle = (input.input.authorIdentifier ?? "")
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9._]/g, "")
    .slice(0, 30);
  const useIndonesian = looksIndonesian(input.input.content);
  const greeting = handle
    ? `${useIndonesian ? "Halo" : "Hi"} @${handle},`
    : useIndonesian
      ? "Halo,"
      : "Hi there,";
  const body = (
    useIndonesian ? REPLY_TEMPLATES_ID : REPLY_TEMPLATES
  )[input.category];
  const full = `${greeting} ${body}`;
  return full.length > 450 ? `${full.slice(0, 447).trimEnd()}...` : full;
}
