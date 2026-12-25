import {
  computeLeadScore,
  priorityFromScore,
  type LeadCategory,
  type PostIntent,
} from "@/lib/domain";
import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { ensurePortfolioLink } from "./reply-text";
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
  /\b(web ?apps?|web application|aplikasi|aplikasi web|sistem|saas|dashboard|booking system|sistem booking|sistem reservasi|sistem pemesanan|sistem informasi|sistem internal|aplikasi internal|member portal|member area|members area|membership area|client portal|portal klien|internal (?:web )?app|inventory (?:system|app)|sistem inventaris|aplikasi inventaris|purchase orders|visit reports|point of sale|aplikasi kasir|sistem kasir|pos|kasir|erp|crm|aplikasi absensi|sistem absensi|booking online)\b/i;

const DEVELOPER_NEED =
  /\b(?:looking for|looking to hire|hiring|need|need to hire|searching for|recommend(?:ations?)? for|can anyone recommend|does anyone know|anyone know|know a|butuh|membutuhkan|perlu|cari|mencari|sedang cari|lagi cari|rekomendasi|minta rekomendasi)\b[^.!?]{0,60}\b(?:web developer|developer|pengembang web|pengembang aplikasi|programmer|pemrogram|freelancer|dev team|tim developer|dev shop|software developer|software engineer|web programmer|programmer web)\b/i;

const NEED_THEN_WEBSITE =
  /\b(?:need|needs|need help|looking for|looking to|want|wants|searching for|hire|hiring|recommend(?:ations?)? for|anyone know(?: a| any)?|is there anyone|who can|who should we talk to|adakah|ada yang|bisa bantu|butuh|membutuhkan|perlu|mau|ingin|pengen|pingin|cari|mencari|carikan|bikin|bikinin|bikinkan|buatkan)\b[^.!?]{0,70}\b(?:website|web site|landing page|company profile|profil perusahaan|webpage|web page|wordpress site|situs wordpress|situs|situs web|laman web|halaman web|aplikasi web|web app|webapp|toko online|online store|web)\b/i;

const WEBSITE_THEN_NEED =
  /\b(?:website|web site|landing page|site|situs|situs web|web ?apps?|aplikasi(?: web)?|sistem)\b[^.!?]{0,50}\b(?:needs?|looking for|help us|help me|butuh|membutuhkan|perlu|perlu dibuat|perlu dibuatkan|minta dibuatkan|minta bikin|mau dibuatkan|ingin dibuatkan|pengen dibuatkan|sedang dicari|dicari)\b/i;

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

/**
 * A first-person buying request ("I need a website", "saya butuh jasa website").
 * Content-aware guards must never downgrade a post with this direct request.
 */
const FIRST_PERSON_BUYER_NEED =
  /(?<!["'])\b(?:i|we|saya|aku|kami|kita)(?:'m|'re|\s+(?:am|are))?\b(?:\s+(?:really|badly|urgently|also|just|only|cuma|lagi|sedang)){0,2}\s+(?:need|needs|want|wants|butuh|membutuhkan|perlu|ingin|mau|pengen|pingin|looking for|searching for|cari|mencari|bikinin|bikinkan|buatkan|buatin)\b(?!\s+(?:\d+\s+)?(?:clients?|customers?|work|projects?|orders?|leads?|klien|pelanggan|proyek|order|pesanan|freelancers?|partners?))[^.!?]{0,100}\b(?:website|web ?site|web ?apps?|aplikasi|landing page|online store|toko online|e-?commerce|situs|web|developer|designer|desainer|programmer|jasa)\b/i;

/**
 * Clear provider giveaways/offers that can still contain a first-person
 * "bikinin website" or "mau buka jasa" phrase.
 */
const STRONG_OFFERING_OVERRIDE_PATTERN =
  /\b(?:(?:bikinin|bikinkan|buatin|buatkan)\s+(?:website|web|landing page|aplikasi)\b[^.!?\n]{0,40}\bgratis\b|(?:buka|membuka)\s+jasa\b)/i;

/** The author asks providers to send their portfolio/rates instead of selling. */
const ASKING_FOR_PROVIDER_PATTERN =
  /\b(?:dm|message|text|chat|contact|wa|whatsapp|hubungi|kirim|send)\b[^.!?\n]{0,25}\b(?:portfolio|portofolio|cv|resume|rate|rates|price|pricing|quote|penawaran|harga|estimasi)\b|\b(?:dm|message|text|contact|hubungi)\s+(?:me|us|aja)\s+(?:your|ur)\b|\b(?:dm|message|text|contact|hubungi)\s+(?:me|us|aja)\b[^.!?\n]{0,25}\b(?:if you can|if you'?re able|if available|to help|with (?:this|the) (?:project|job|build|website))\b/i;

/**
 * Provider self-promotion, ads, and lead-gen offers. These mention the exact
 * buyer keywords but their author is selling, not buying, so they are never
 * relevant website-buying leads regardless of AI misclassification or learned
 * positive feedback.
 */
const SELLER_OFFERING_GUARD_PATTERNS: readonly RegExp[] = [
  // "Anyone need a landing page? Just DM me!" / "Need a landing page? DM me"
  /\b(?:need|needs|want|wants|looking for)\b[^.!?\n]{0,80}\?\s*(?:just\s+|pls\s+|please\s+)?(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|now|for|aja)\b/i,
  // "If you need a business website, DM me"
  /\b(?:if|kalau|kalo)\s+(?:you|kamu|anda|kalian)\s+(?:need|needs|want|wants|butuh|mau|ingin|pengen|pingin)\b[^.!?\n]{0,100}\b(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|kami|aja)\b/i,
  // "I build fast, responsive websites ..." / "We create web apps ..."
  /\b(?:i|we)\s+(?:build|create|design|develop|make)\b[^.!?\n]{0,60}\b(?:websites?|web ?apps?|landing pages?|online stores?|e-?commerce (?:sites?|websites?|stores?|shops?)|web applications?)\b/i,
  // "Do you need a website for your business? Start with a link."
  /\bdo you need (?:a |an )?(?:new )?(?:website|web ?site|web ?app|landing page|online store|e-?commerce(?: website)?)\b/i,
  // "You need a new website for your business. We've got you covered."
  /\bwe(?:'ve| have)?\s+got\s+(?:you|u)\s+covered\b/i,
  // "Start your online store today. Let's build your online store."
  /\bstart your (?:online store|online shop|e-?commerce|website|web ?site|web ?app|landing page)\b/i,
  /\blet'?s build your (?:online store|online shop|e-?commerce|website|web ?site|web ?app|landing page)\b/i,
  // "a company that builds websites ..." / agency self-description
  /\b(?:company|agency|studio|team|business|freelancer)\s+that\s+(?:builds?|creates?|designs?|develops?|makes?)\s+(?:websites?|web ?sites?|web ?apps?|landing pages?|online stores?|e-?commerce)\b/i,
  /\bwe(?:'re| are)\b[^.!?\n]{0,60}\b(?:digital marketing|web (?:design|development)|software|marketing|creative|design)\s+(?:agency|studio|company|firm)\b/i,
  /\bwe help (?:local )?businesses (?:get|grow|reach|attract)\b/i,
  // "What's stopping you from getting a website? If you need any, let's connect"
  /\bwhat'?s stopping you from (?:getting|building|launching|starting)\b/i,
  /\bif you need any,\s*let'?s connect\b/i,
  // "Ingin buat website untuk perusahaan kamu? Konsultasi Gratis Disini"
  /\bkonsultasi gratis\b/i,
  // "aku mau bikinin website gratis buat 2 usaha" / "aku lagi mau buka jasa"
  STRONG_OFFERING_OVERRIDE_PATTERN,
  // "aku bantu lihat dulu masalahnya" / provider offering help
  /\b(?:aku|saya|kami|kita)\s+bantu\b/i,
  // "Looking for Web Projects? We have multiple projects..." / "we can help"
  /\blooking for (?:web |website |design |development )?projects\b/i,
  /\bwe can help\b/i,
  // "silakan iklankan bisnis kamu di sini"
  /\b(?:iklankan|promosikan)\s+(?:bisnis|usaha|produk)\b/i,
  // "Punya ide aplikasi untuk bisnismu? Yuk diskusi dulu... DM aja"
  /\bpunya ide (?:aplikasi|website|web|project|proyek)\b[^\n]{0,120}\bdm\b/i,
  // "I'm opening up my Corporate Training Calendar"
  /\b(?:i'?m|i am|we'?re|we are)\s+opening\s+up\b/i,
  // MLM / referral promos: "Lemomo punya visi menuju pasar global... Tutorial daftar via DM"
  /\bpunya visi (?:menuju|untuk|menjadi)\b/i,
  /\b(?:tutorial )?daftar via dm\b/i,
  // "I got a website developer who creates websites at $50 ..."
  /\b(?:i|we)\s+(?:got|have|found)\b[^.!?\n]{0,50}\b(?:developer|designer|programmer|dev team|team)\b/i,
  // "Aku bisa bantu hubungkan dengan tim pengembang" / "saya siap kerjakan"
  /\b(?:aku|saya|kami|kita)\s+(?:bisa|siap)\s+(?:bantu|membantu|hubungkan|kerjakan|buatkan|bikinkan|bangunkan)\b/i,
  // "Kami membuka jasa ..." / "menerima order ..."
  /\b(?:aku|saya|kami|kita)\s+(?:buka|membuka|menerima|menyediakan|menawarkan)\s+(?:jasa|order|pesanan|proyek|project|commission)\b/i,
  /\b(?:open|buka|terima|menerima)\s+(?:jasa|order|pesanan|commission|proyek|project)\b/i,
  // "My client said this about my work ..." / client testimonial ads
  /\b(?:my|our)\s+(?:client|clients|customers?)\b[^.!?\n]{0,120}\b(?:about (?:my|our) work|said|testimonial|review|results?)\b/i,
  // "DM me if you're interested" (provider inviting buyers)
  /\b(?:dm|message|chat|contact|hubungi)\s+(?:me|us)\s+if\s+(?:you'?re|you are|interested)\b/i,
  // "I've got 70 businesses ... looking for web designers"
  /\b(?:i'?ve|i have|we'?ve|we have)\s+(?:got|had)\b[^.!?\n]{0,20}\b\d+\s+(?:businesses|companies|clients|stores|shops|leads)\b/i,
  // agency ads and business-growth hooks
  /\blooking to (?:take|grow|scale|boost) your (?:business|brand|store|shop)\b/i,
  /\b(?:is|are)\s+here\s+to\s+(?:help|turn|take|build|grow)\b/i,
  /\b(?:whatsapp|wa|hubungi|contact)\b[^.!?\n]{0,15}\+?\d[\d\s()-]{7,}\b/i,
];

const JASA_OFFERING_PATTERN =
  /\b(?:jasa|layanan)\s+(?:pembuatan\s+)?(?:website|web|landing page|desain|aplikasi|toko online)\b/i;

const BUYER_INQUIRY_CUE =
  /\b(?:butuh|membutuhkan|perlu|cari|mencari|dicari|rekomendasi|rekomendasiin|saran|ada(?: gak| ga|kah)? yang|adakah|ingin|mau|pengen|pingin|tolong|bisa bantu)\b/i;

/**
 * Advice, checklists, engagement questions, tool shares, and community-promo
 * threads. These are discussion content, not buying requests.
 */
const NON_BUYER_DISCUSSION_GUARD_PATTERNS: readonly RegExp[] = [
  /^(?:diskusi|menurut|pendapat|opini|hot take|bahas|membahas)\b/i,
  /\bdid you (?:check|update|review|audit|test|lock|know)\b[^?]{0,100}\?/i,
  /\bwhat happens (?:if|when)\b[^?]{0,120}\?/i,
  /\bsupport (?:local|small)(?: and (?:local|small))? (?:businesses?|shops?)\b/i,
  /\bpost a link to your (?:online )?(?:store|shop|website)\b/i,
  /\bcheck out the thread\b/i,
  /^\s*you need\s*:/i,
  /\b\d+%\s+of\s+(?:devs?|developers?|founders?|people|business(?:es)?)\b/i,
  /\bbuild\s*(?:→|->|>)\s*launch\s*(?:→|->|>)\s*sell\b/i,
  /\bsebelum\s+(?:bikin|buat|membuat|membangun)\s+(?:website|web|landing page|aplikasi)\b[^.!?]{0,60}\b(?:coba|pikirkan|jawab|tanyakan|tentukan|susun)\b/i,
  /\bcoba jawab\b/i,
  /\bbelum tahu mulai dari mana\b/i,
  /\bcobain\b/i,
  /\btry (?:this|it) out\b/i,
  /\bminta ai kalian\b/i,
  /\b(?:gue|aku|saya)\s+modif\b/i,
  /\b(?:biasanya|normalnya|dulu)\b[^.!?]{0,60}\b(?:butuh|perlu)\b[^.!?]{0,40}\b(?:sekarang|kini)\b[^.!?]{0,30}\b(?:cuman|hanya|cuma|menit)\b/i,
  /\b(?:tips|cara|panduan)\s+(?:bikin|buat|membuat|membangun|memilih)\s+(?:website|web|landing page|aplikasi)\b/i,
  // Asking whether an existing product exists, not hiring someone to build one:
  // "Is there a website or app where old people need friends?"
  /^\s*is there (?:a|an) (?:website|web ?app|app|platform|tool|service)\b[^?]{0,100}\b(?:where|that|which)\b/i,
  // Career/education posts that happen to mention e-commerce tools.
  /^\s*mau jadi\b/i,
  // Tool/agency promo about testing or replacing a site.
  /\bbuild the new (?:site|website) beside the old\b/i,
  // Self-showcase / maker posts: "I just vibecoded a web app", "Aku? Bikin browser..."
  /\b(?:i|we)\s+(?:just\s+)?(?:vibecoded|built|made|launched|shipped|created)\b[^.!?\n]{0,80}\b(?:web ?apps?|websites?|web ?sites?|apps?|sites?)\b/i,
  /\b(?:aku|gue|saya)\?\s+(?:bikin|buat)\b/i,
  /\b(?:bikin|buat|membuat)\s+(?:web|website|aplikasi|web ?app)\b[^.!?\n]{0,80}\b(?:pake|pakai|dengan)\s+(?:ai|chatgpt|claude|kotlin|flutter|react|next\.?js|laravel)\b/i,
  // Asking for opinions: "Menurut kalian mending subscribe ChatGPT atau Claude?"
  /\bmenurut (?:kalian|kamu|anda|lu|gue|kita)\b/i,
  // Advice/article hooks: "Here's when a website starts paying for itself"
  /\bhere'?s (?:when|why|how)\b/i,
  // Hosting/billing advice: "Before your web hosting renews, check your invoice"
  /\bbefore your .{0,40} renews\b/i,
  /\bcheck your invoice\b/i,
  // Appreciation for a site someone else built.
  /\b(?:makasih|terima kasih)\b[^.!?]{0,50}\b(?:bikin|buat|membuat)\s+(?:website|web|aplikasi)\b/i,
  // Existing-site anecdotes: "perlu book dulu lewat website pintar bank BI"
  /\b(?:book|booking|daftar|order|pesan|beli|cek)\b[^.!?\n]{0,40}\b(?:lewat|via|di)\s+(?:website|aplikasi|web)\b/i,
  // Creator/UGC recruitment is not a website-buying request.
  /\blooking for (?:creators?|influencers?|ugc|brand ambassadors?|affiliates?)\b/i,
  // AI tool chatter: "claude udah bisa bantu bikin online suatu app"
  /\b(?:claude|chatgpt|gemini|ai)\b[^.!?\n]{0,80}\b(?:udah bisa|bisa bantu|bisa|can)\b[^.!?\n]{0,40}\b(?:bikin|buat|membuat|create|build)\b[^.!?\n]{0,30}\b(?:online|website|web|app|aplikasi|web ?app)\b/i,
  // "online" in a connectivity/gaming complaint ("I need to be online ...
  // online store for the story mode"), not a store-building request.
  /\b(?:need|needs|have|has)\s+to\s+be\s+online\b/i,
  /\b(?:must|should)\s+be\s+online\s+to\s+play\b/i,
  /\bonline store for (?:the )?(?:story|single player|game)\b/i,
  // Store owners asking for feedback on their own existing store/site.
  /^\s*check\s*out\s*(?:my|our)\s*(?:online\s+)?(?:store|shop|website|web ?site|site|shopify)\b/i,
  /\bgive me (?:all )?(?:the )?(?:feedback|review|opinions?)\b[^.!?\n]{0,60}\bhttps?:\/\//i,
  // Community engagement threads: "Drop your business or side hustle with
  // links below! ... Follow, connect, and show some love!"
  /\bdrop your (?:business|side hustle|store|shop|website|link)\b/i,
  /\bfollow,\s*connect,\s*and show some love\b/i,
  // Networking/community invitation, not a buying request.
  /^\s*if you(?:'re| are)\b[^\n]{0,180}\blet'?s connect\b/i,
];

export type NonBuyerGuard = {
  kind: "offering_service" | "discussion" | "hiring";
  classification: "Not Relevant" | "General Business Discussion";
  reason: string;
  explanation: string;
};

/**
 * Deterministic content-aware override for posts that are clearly not buyer
 * leads even though they contain website/service keywords. Runs before AI
 * calls and again after AI/learning calibration so neither provider mistakes
 * nor learned positive feedback can turn providers, ads, or advice into leads.
 */
export function detectNonBuyerGuard(content: string): NonBuyerGuard | null {
  const text = normalizeText(content);
  if (!text) return null;
  const strongOffering = STRONG_OFFERING_OVERRIDE_PATTERN.test(text);
  if (FIRST_PERSON_BUYER_NEED.test(text) && !strongOffering) return null;
  const askingForProvider = ASKING_FOR_PROVIDER_PATTERN.test(text);

  if (JOB_POSTING_PATTERN.test(text)) {
    return {
      kind: "hiring",
      classification: "Not Relevant",
      reason: "is a job opening or recruitment post, not a buyer request",
      explanation:
        "Not a buyer lead: the author is recruiting for a role instead of asking to buy a service.",
    };
  }

  const matchesSeller =
    SELLER_OFFERING_GUARD_PATTERNS.some((pattern) => pattern.test(text)) ||
    (JASA_OFFERING_PATTERN.test(text) && !BUYER_INQUIRY_CUE.test(text)) ||
    (!askingForProvider &&
      (/\b(?:i|we)\s+(?:bisa|siap)\s+(?:bantu|kerjakan|buatkan)\b/i.test(text) ||
        /\b(?:open for (?:work|project|projects|commission|freelance)|open commission|hire me|dm me for|available for (?:work|freelance|projects?))\b/i.test(
          text,
        )));
  if (matchesSeller) {
    return {
      kind: "offering_service",
      classification: "Not Relevant",
      reason: "promotes or offers the author's own service instead of asking to buy",
      explanation:
        "Not a buyer lead: the author is offering or promoting a service, not requesting one for their own project.",
    };
  }

  const matchesDiscussion = NON_BUYER_DISCUSSION_GUARD_PATTERNS.some(
    (pattern) => pattern.test(text),
  );
  if (matchesDiscussion) {
    return {
      kind: "discussion",
      classification: "General Business Discussion",
      reason: "reads as advice, promotion, or discussion rather than a buying request",
      explanation:
        "Not a buyer lead: the post shares advice, promotion, or general discussion instead of asking to buy a service.",
    };
  }
  return null;
}

export function applyContentAwareGuards(
  analysis: AiAnalysis,
  content: string,
): AiAnalysis {
  const guard = detectNonBuyerGuard(content);
  if (!guard) return analysis;
  if (
    !analysis.isRelevant &&
    (analysis.classification === "Not Relevant" ||
      analysis.postIntent === guard.kind)
  ) {
    return analysis;
  }
  const intentScore = Math.min(20, clamp(analysis.intentScore));
  const relevanceScore = Math.min(15, clamp(analysis.relevanceScore));
  const specificityScore = Math.min(25, clamp(analysis.specificityScore));
  const opportunityScore = Math.min(15, clamp(analysis.opportunityScore));
  const weighted = computeLeadScore({
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
  });
  return {
    ...analysis,
    isRelevant: false,
    classification: guard.classification,
    postIntent: guard.kind,
    businessContext: null,
    requirements: [],
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
    score: Math.min(weighted, 49),
    priority: "Low",
    explanation: `${guard.explanation} ${analysis.explanation}`.slice(0, 600),
    suggestedReply: null,
  };
}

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

function normalizeText(content: string): string {
  return content
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2014\u2013]/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

export function analyzeHeuristic(input: AnalyzeInput): AiAnalysis {
  const text = normalizeText(input.content);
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
    ? `Analysis: ${matched.join("; ")}. Score ${score}/100, so priority is ${priority}.`
    : category === "General Business Discussion"
      ? `Analysis: ${matched.join("; ")}. It reads as a general discussion rather than an active buying signal.`
      : `Analysis: ${matched.join("; ")}. No clear website development need is present.`;

  const analysis: AiAnalysis = {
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
  return applyContentAwareGuards(analysis, text);
}

/**
 * Conservative local pre-filter used before calling the AI provider. Returns a
 * heuristic analysis for posts that are clearly not website-development leads
 * so they can be classified as relevant/not relevant without spending provider
 * quota; returns null when the post deserves AI analysis.
 */
export function prefilterNonRelevant(input: AnalyzeInput): AiAnalysis | null {
  const text = normalizeText(input.content);
  const analysis = analyzeHeuristic(input);
  if (analysis.isRelevant) return null;

  // Clear negative, job, self-promotion, and general-discussion posts are
  // classified locally. Discussion posts are non-leads by the scoring policy.
  if (NEGATIVE_NEED.test(text)) return analysis;
  if (JOB_POSTING_PATTERN.test(text)) return analysis;
  if (OFFERING_SERVICE_PATTERN.test(text)) return analysis;
  if (
    analysis.postIntent === "discussion" ||
    analysis.postIntent === "offering_service" ||
    analysis.postIntent === "hiring"
  ) {
    return analysis;
  }

  const hasBusinessOrWebSignal =
    BUSINESS_TERMS.test(text) ||
    WEBSITE_TERM.test(text) ||
    ECOMMERCE.test(text) ||
    WEB_APP.test(text) ||
    DEVELOPER_TERM.test(text) ||
    DEVELOPER_NEED.test(text);
  if (!hasBusinessOrWebSignal) return analysis;

  // With a business/web signal but no clear request, keep the ambiguous post
  // for the provider; only classify posts with no relevant signal locally.
  return null;
}

const REPLY_TEMPLATES: Record<LeadCategory, string> = {
  "Website Development Needed":
    "I'd love to build your website. Let me start with a free demo so you can see the quality before we talk about a deal. What pages do you need first?",
  "Website Redesign Needed":
    "I can help redesign your site. Let me show you a free demo first so you can see the difference before we talk about a deal. Share the current link?",
  "E-commerce Website Needed":
    "I can build your online store. Let me start with a free demo so you can see the quality before we talk about a deal. What are you selling?",
  "Web Application Needed":
    "I can build your web app. Let me start with a free demo so you can see the quality before we talk about a deal. Which workflow matters most?",
  "Looking for Web Developer":
    "I'd love to help with your project. Let me start with a free demo so you can see the quality before we talk about a deal. What's the scope?",
  "General Business Discussion":
    "I build websites and web apps. Let me start with a free demo so you can see the quality before we talk about a deal. What are you working on?",
  "Not Relevant":
    "I build websites and web apps. Let me start with a free demo so you can see the quality before we talk about a deal. Reach out anytime.",
};

const REPLY_TEMPLATES_ID: Record<LeadCategory, string> = {
  "Website Development Needed":
    "Saya suka bantu buat website barunya. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Halaman apa yang dibutuhkan?",
  "Website Redesign Needed":
    "Saya bisa bantu redesign website-nya. Mari saya tunjukkan demo gratis dulu supaya Anda lihat perbedaannya sebelum kita bicara kesepakatan. Boleh share link-nya?",
  "E-commerce Website Needed":
    "Saya bisa bikin toko online-nya. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Jual apa?",
  "Web Application Needed":
    "Saya bisa bangun web app-nya. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Fitur apa yang paling penting?",
  "Looking for Web Developer":
    "Saya senang bantu proyek ini. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Scope-nya seperti apa?",
  "General Business Discussion":
    "Saya bikin website dan web app. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Lagi ngerjain apa?",
  "Not Relevant":
    "Saya bikin website dan web app. Mari saya kasih demo gratis dulu supaya Anda lihat kualitasnya sebelum kita bicara kesepakatan. Chat kapan saja ya.",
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
  const portfolioLine = useIndonesian
    ? `Portofolio saya: ${PORTFOLIO_URL}`
    : `Some of my work: ${PORTFOLIO_URL}`;
  const full = `${greeting} ${body}\n\n${portfolioLine}`;
  return ensurePortfolioLink(full, THREADS_REPLY_MAX_CHARS);
}
