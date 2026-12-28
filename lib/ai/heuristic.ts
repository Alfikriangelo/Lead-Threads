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

const INVENTORY_APP =
  /\b(?:inventory(?:\s+(?:management|system|app|application|software))?|inventaris(?:asi)?|inventori|persediaan(?:\s+barang)?|manajemen\s+stok|sistem\s+stok|aplikasi\s+stok|aplikasi\s+inventory|sistem\s+inventory|aplikasi\s+inventaris|sistem\s+inventaris|aplikasi\s+gudang|sistem\s+gudang|stock\s+management|warehouse\s+management|stock\s+opname|stok\s+opname|stock\s+in\s*\/?\s*out|stok\s+masuk\s*\/?\s*keluar|aplikasi\s+kasir|sistem\s+kasir|point\s+of\s+sale|purchase\s+orders?|batch\s+po|sku|barcode|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|erp|crm|software\s+custom|custom\s+(?:software|app|application|system)|aplikasi\s+custom|sistem\s+custom|aplikasi\s+internal|sistem\s+internal|otomatisasi\s+(?:stok|inventory|bisnis|usaha))\b/i;

const INVENTORY_FEATURE_SIGNAL =
  /\b(?:inventory|inventaris|inventori|persediaan|stok|stock|sku|barcode|qr\s*code|purchase\s*order|batch\s*po|po|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|multi[-\s]?cabang|multi[-\s]?gudang|gudang|warehouse|stock\s*opname|stok\s*opname|kadaluarsa|kedaluwarsa|expired|supplier|pemasok|laporan|report|kasir|point\s*of\s*sale|invoice|struk|faktur|notifikasi|alert|barang\s*(?:masuk|keluar)|harga\s*grosir|otomatisasi|automation)\b/gi;

const CUSTOM_BUILD_REQUEST =
  /\b(?:bikinin|bikinkan|buatin|buatkan|dibuatkan|dibikinin|mau\s+bikin|ingin\s+bikin|pengen\s+bikin|mau\s+buat|ingin\s+buat|pengen\s+buat|minta\s+dibuatkan|jasa\s+pembuatan|custom|build|create|develop|developing|make|otomatisasi|automation)\b/i;

const HOW_TO_CUE =
  /^(?:cara|tips|tutorial|panduan|belajar|how to|gimana cara)\b|\b(?:cara|tutorial|tips|panduan|belajar)\s+(?:bikin|buat|membuat|membangun|memakai|pakai|menggunakan|setting|memilih|install)\b/i;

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
  /\b(need|needs|looking for|looking to|hiring|want|wants|searching for|recommend(?:ations?)? for|who can help|who should we talk to|please dm|dm me|drop your portfolio|is there anyone|butuh|membutuhkan|perlu|mencari|cari|ingin|mau|pengen|pingin|rekomendasi|minta rekomendasi|bisa bantu|ada yang bisa|lowongan|loker|dibutuhkan|dicari|kirim cv|bikinin|bikinkan|buatin|buatkan|dibuatkan|dibikinin)\b/i;

const URGENCY =
  /\b(?:asap|secepatnya|segera|urgent|this month|next month|this week|next week|start early|start asap|end of january|deadline|timeline|launch(?:ing)?|rilis|bulan ini|bulan depan|minggu ini|minggu depan|akhir bulan|awal bulan|akhir tahun|target|sebelum (?:lebaran|hari raya|natal|tahun baru|bulan|akhir)|dibutuhkan segera|butuh cepat|by (?:january|february|march|april|may|june|july|august|september|october|november|december)|before (?:our|the|next))\b|\b\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:weeks?|months?|days?|minggu|bulan|hari)\b/gi;

const BUDGET =
  /\b(?:budget|anggaran|price|pricing|harga|tarif|biaya|idr|rp|juta|ribuan?|jt|rb|million|usd|pay|bayar|quote|penawaran|cost|approved|disetujui|cash|transfer|dp)\b|\$/gi;

const CONCRETE_DETAIL =
  /\b(?:\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:pages?|halaman|weeks?|minggu|months?|bulan|days?|hari|branches|cabang|users|pengguna|beta users|million|juta|idr)|payment gateway|midtrans|xendit|qris|booking form|form booking|reservation form|form reservasi|form pemesanan|appointment reminders?|pengingat (?:janji|booking|reservasi)|offline mode|mode offline|figma|dashboard|billing|login|checkout|keranjang|variants|varian|vouchers|voucher|tracking page|halaman tracking|multilingual|multi bahasa|multibahasa|portfolio|portofolio|cms|migration|migrasi|reminders?|pengingat|inventory(?:\s+(?:management|system|app|application|software))?|inventaris(?:asi)?|inventori|persediaan(?:\s+barang)?|purchase\s+orders?|batch\s*po|whatsapp|product catalog|katalog produk|company profile|profil perusahaan|project gallery|galeri proyek|menu|location map|peta lokasi|ongkir|pengiriman|pembayaran|payment|notifikasi|notification|laporan|report|integrasi|integration|otentikasi|barcode|struk|receipt|langganan|subscription|stok\s*(?:masuk|keluar|in|out)(?:\s*(?:\/|dan|and|-|sampai|hingga)\s*(?:keluar|masuk|out|in))?|stok(?:\s*(?:barang|real[-\s]?time|minimum|menipis|opname))?|stock(?:\s*(?:in|out|opname|real[-\s]?time|level))?|real[-\s]?time\s*(?:stok|stock)|sku|stock\s*opname|stok\s*opname|scan\s*(?:barcode|qr)|batch\s*po|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|multi[-\s]?cabang|multi[-\s]?gudang|gudang|warehouse|supplier|pemasok|kadaluarsa|kedaluwarsa|expired|alert|hak\s*akses|user\s*role|qris|midtrans|xendit|kasir|point\s*of\s*sale|erp|crm|aplikasi\s*custom|sistem\s*custom|otomatisasi|automation|harga\s*grosir)\b/gi;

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

type BusinessAppFeature = {
  key: string;
  idLabel: string;
  enLabel: string;
  pattern: RegExp;
};

/**
 * Buyer-stated features for custom business apps. Only features actually
 * present in the post are repeated back in a reply draft; nothing is invented.
 */
const BUSINESS_APP_FEATURES: readonly BusinessAppFeature[] = [
  {
    key: "stock-io",
    idLabel: "stok masuk/keluar",
    enLabel: "stock in/out",
    pattern:
      /\b(?:stok|stock|barang)\s*(?:masuk|keluar|in|out)(?:\s*(?:dan|and|sampai|-|\/)\s*(?:keluar|masuk|out|in))?\b|\b(?:stock\s*in\s*\/?\s*out|stok\s*in\s*out|stok\s*masuk\s*keluar|barang\s*masuk\s*keluar|mutasi\s*stok|stock\s*movements?)\b/i,
  },
  {
    key: "realtime-stock",
    idLabel: "stok real-time",
    enLabel: "real-time stock",
    pattern:
      /\b(?:(?:stok|stock|inventory|inventaris|persediaan)\s*(?:real[-\s]?time|realtime|langsung|live|terkini)|real[-\s]?time\s*(?:stok|stock|inventory|inventaris|persediaan))\b/i,
  },
  {
    key: "sku",
    idLabel: "SKU",
    enLabel: "SKU",
    pattern:
      /\b(?:sku|kode\s*(?:barang|produk|item|stok)|item\s*code|product\s*code)\b/i,
  },
  {
    key: "barcode",
    idLabel: "scan barcode",
    enLabel: "barcode scan",
    pattern:
      /\b(?:scan(?:ning)?\s*(?:barcode|qr(?:\s*code)?|kode)|barcode(?:\s*scan(?:ner)?)?|pemindai\s*barcode|qr\s*code|scanner\s*barcode|scan\s*qr)\b/i,
  },
  {
    key: "batch-po",
    idLabel: "batch PO",
    enLabel: "batch PO",
    pattern:
      /\b(?:batch\s*po|purchase\s*orders?|po\s*(?:batch|massal|sekaligus|otomatis|rutin)|pesanan\s*pembelian|order\s*pembelian|surat\s*pesanan|restock\s*(?:otomatis|batch)?|re-?order|auto\s*po)\b/i,
  },
  {
    key: "multi-user",
    idLabel: "multi-user",
    enLabel: "multi-user",
    pattern:
      /\b(?:multi[-\s]?users?|multi\s*pengguna|banyak\s*(?:user|pengguna|akun)|beberapa\s*(?:user|pengguna|akun)|hak\s*akses|user\s*roles?|multi\s*akun|akun\s*(?:staff|karyawan|admin|kasir)|admin\s*(?:&|dan|and)\s*kasir)\b/i,
  },
  {
    key: "multi-price",
    idLabel: "multi-harga",
    enLabel: "multi-price",
    pattern:
      /\b(?:multi[-\s]?prices?|multi[-\s]?harga|banyak\s*harga|harga\s*(?:grosir|bertingkat|reseller|member|khusus|cabang)|tier(?:ed)?\s*pric(?:e|es|ing)|price\s*lists?|daftar\s*harga)\b/i,
  },
  {
    key: "multi-branch",
    idLabel: "multi-cabang/gudang",
    enLabel: "multi-branch/warehouse",
    pattern:
      /\b(?:multi[-\s]?(?:cabang|outlet|toko|store|gudang|warehouse)|banyak\s*(?:cabang|gudang|outlet|toko)|beberapa\s*(?:cabang|gudang)|multi\s*lokasi|cabang|gudang|warehouse|lokasi\s*usaha)\b/i,
  },
  {
    key: "stock-opname",
    idLabel: "stock opname",
    enLabel: "stock opname",
    pattern:
      /\b(?:stock\s*opname|stok\s*opname|opname\s*(?:stok|stock|barang)|audit\s*(?:stok|stock|inventaris)|stock\s*take|penyesuaian\s*stok)\b/i,
  },
  {
    key: "reports",
    idLabel: "laporan & rekap",
    enLabel: "reports & recap",
    pattern:
      /\b(?:laporan(?:\s*(?:stok|stock|penjualan|keuangan|inventory))?|reports?|rekap(?:an)?|export\s*(?:ke\s*)?excel|ekspor\s*data)\b/i,
  },
  {
    key: "pos",
    idLabel: "kasir/POS",
    enLabel: "POS/cashier",
    pattern:
      /\b(?:kasir|point\s*of\s*sale|pos|mesin\s*kasir|aplikasi\s*kasir)\b/i,
  },
  {
    key: "supplier",
    idLabel: "data supplier",
    enLabel: "supplier data",
    pattern: /\b(?:suppliers?|pemasok|vendor|distributor)\b/i,
  },
  {
    key: "expiry",
    idLabel: "batch & tanggal kadaluarsa",
    enLabel: "batch & expiry dates",
    pattern:
      /\b(?:expir(?:ed|y|ation)|kadaluarsa|kedaluwarsa|tanggal\s*(?:produksi|expired|kadaluarsa)|nomor\s*(?:batch|lot)|lot\s*barang)\b/i,
  },
  {
    key: "notifications",
    idLabel: "notifikasi otomatis",
    enLabel: "automated notifications",
    pattern:
      /\b(?:notifikasi|notifications?|alert|peringatan|stok\s*menipis|low[-\s]?stock|stok\s*minimum|minimum\s*stok|reorder\s*point)\b/i,
  },
  {
    key: "invoicing",
    idLabel: "cetak invoice/struk",
    enLabel: "invoice/receipt printing",
    pattern:
      /\b(?:invoice|faktur|struk|receipts?|nota|surat\s*jalan|delivery\s*orders?|cetak\s*(?:invoice|struk|faktur|nota))\b/i,
  },
  {
    key: "customer",
    idLabel: "data pelanggan/member",
    enLabel: "customer/member data",
    pattern:
      /\b(?:pelanggan|customers?|member|membership|loyalty|poin\s*(?:member|pelanggan)?)\b/i,
  },
  {
    key: "catalog",
    idLabel: "katalog produk",
    enLabel: "product catalog",
    pattern:
      /\b(?:katalog(?:nya)?(?:\s*produk)?|product\s*catalog|kategori\s*produk|varian\s*produk|catalog)\b/i,
  },
  {
    key: "payment",
    idLabel: "pembayaran/QRIS",
    enLabel: "payment/QRIS",
    pattern:
      /\b(?:pembayaran|payments?|qris|transfer|cod|e-?wallet|midtrans|xendit|cicilan)\b/i,
  },
  {
    key: "accounting",
    idLabel: "pembukuan/laba-rugi",
    enLabel: "bookkeeping/profit-loss",
    pattern:
      /\b(?:akuntansi|accounting|pembukuan|laba[-\s]?rugi|profit\s*&?\s*loss|cash\s*flow|arus\s*kas|buku\s*kas|jurnal)\b/i,
  },
  {
    key: "automation",
    idLabel: "otomatisasi alur kerja",
    enLabel: "workflow automation",
    pattern: /\b(?:otomatisasi|automation)\b/i,
  },
];

function inventorySignalCount(text: string): number {
  const matches = text.match(INVENTORY_FEATURE_SIGNAL);
  if (!matches) return 0;
  return new Set(matches.map((match) => match.toLowerCase())).size;
}

function detectBusinessAppFeatures(text: string): BusinessAppFeature[] {
  const matched = BUSINESS_APP_FEATURES.filter((feature) =>
    feature.pattern.test(text),
  );
  // For inventory/POS replies, surface the concrete stock features first so
  // the reply mirrors the buyer's list even when the post mentions many extras.
  if (
    INVENTORY_APP.test(text) ||
    inventorySignalCount(text) >= 2
  ) {
    const priorityOrder = [
      "stock-io",
      "realtime-stock",
      "sku",
      "barcode",
      "batch-po",
      "multi-user",
      "multi-price",
      "multi-branch",
      "stock-opname",
      "notifications",
      "reports",
      "catalog",
      "pos",
      "supplier",
      "expiry",
      "invoicing",
      "customer",
      "payment",
      "accounting",
      "automation",
    ];
    return [...matched].sort(
      (a, b) => priorityOrder.indexOf(a.key) - priorityOrder.indexOf(b.key),
    );
  }
  return matched;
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

  const buildRequest =
    STRONG_NEED.test(text) ||
    (!HOW_TO_CUE.test(text) &&
      (CUSTOM_BUILD_REQUEST.test(text) ||
        /\b(build|building|launching|custom|our booking system|falling apart|on excel|spreadsheets|want)\b/i.test(
          text,
        )));
  const inventoryApp =
    !discourse &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    (INVENTORY_APP.test(text) || inventorySignalCount(text) >= 3) &&
    buildRequest;
  if (inventoryApp) {
    return {
      category: "Web Application Needed",
      matched: ["describes a custom inventory or business app need"],
      hesitant,
    };
  }

  const webApp = !discourse ? WEB_APP.exec(text) : null;
  if (
    webApp &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    buildRequest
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

/**
 * Job seekers and freelancers advertising availability are offering their own
 * work, not buying a website. A direct first-person buyer request (for example
 * "saya butuh website untuk melamar kerja") is protected by the caller.
 */
const JOB_SEEKER_PATTERN =
  /\b(?:open to work|#opentowork|looking for (?:a |an )?(?:job|work|role|position|employment|opportunity)|seeking (?:a |an )?(?:job|work|role|position|employment|opportunity)|job seeker|fresh graduate|mencari (?:kerja|pekerjaan|lowongan)(?!\s*sama)|cari kerja(?!\s*sama)|butuh kerja|sedang mencari kerja|lamaran kerja)\b/i;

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
  /(?<!["'])\b(?:i|we|saya|aku|kami|kita)(?:'m|'re|\s+(?:am|are))?\b(?:\s+(?:really|badly|urgently|also|just|only|cuma|lagi|sedang)){0,2}\s+(?:need|needs|want|wants|butuh|membutuhkan|perlu|ingin|mau|pengen|pingin|looking for|searching for|cari|mencari|bikinin|bikinkan|buatkan|buatin)\b(?!\s+(?:\d+\s+)?(?:clients?|customers?|work|projects?|orders?|leads?|klien|pelanggan|proyek|order|pesanan|freelancers?|partners?))[^.!?]{0,100}\b(?:website|web ?site|web ?apps?|aplikasi|sistem|software|inventory|inventaris|inventori|stok|stock|gudang|warehouse|sku|barcode|kasir|pos|erp|crm|otomatisasi|automation|landing page|online store|toko online|e-?commerce|situs|web|developer|designer|desainer|programmer|jasa)\b/i;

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
  // "Butuh website portofolio kaya gini? Cek link di bio" / bio-link promos
  /\b(?:cek|check|klik|click|kunjungi|visit|lihat)\b[^.!?\n]{0,25}\b(?:di|in)\s+(?:bio|profil|profile)\b/i,
  /\blink\s+(?:ada\s+)?(?:di|in)\s+(?:bio|profil|profile)\b/i,
  /\b(?:butuh|mau|ingin|need|want|looking for)\b[^.!?\n]{0,80}\?\s*(?:cek|check|klik|click|kunjungi|visit|lihat|link|tautan)\b[^.!?\n]{0,30}\b(?:bio|profil|profile|link|tautan|website|portofolio)\b/i,
  // "Anyone need a landing page? Just DM me!" / "Need a landing page? DM me"
  /\b(?:need|needs|want|wants|looking for)\b[^.!?\n]{0,80}\?\s*(?:just\s+|pls\s+|please\s+)?(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|now|for|aja)\b/i,
  // "If you need a business website, DM me"
  /\b(?:if|kalau|kalo)\s+(?:you|kamu|anda|kalian)\s+(?:need|needs|want|wants|butuh|mau|ingin|pengen|pingin)\b[^.!?\n]{0,100}\b(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|kami|aja)\b/i,
  // "I build fast, responsive websites ..." / "We create web apps ..."
  /\b(?:i|we)\s+(?:build|create|design|develop|make)\b[^.!?\n]{0,60}\b(?:websites?|web ?apps?|landing pages?|online stores?|e-?commerce (?:sites?|websites?|stores?|shops?)|web applications?)\b/i,
  // "Do you need a website for your business? Start with a link."
  /\bdo you need (?:a |an )?(?:new )?(?:website|web ?site|web ?app|landing page|online store|e-?commerce(?: website)?)\b/i,
  // "Need a website for your clinic or healthcare business? Get it live..."
  // "Need a Website or App for your business? ... ₹29,999"
  /\b(?:need|want)\s+(?:a|an)?\s*(?:new\s+|professional\s+|modern\s+|custom\s+)?(?:website|web ?site|web ?app|landing page|online store|e-?commerce(?: website)?|app|application)\b[^.!?\n]{0,60}\bfor your\b/i,
  // "GET IT LIVE WITHIN JUST 7 DAYS!"
  /\bget it live within\b/i,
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
  /\b(?:aku|saya|kami|kita)\s+(?:bisa|siap)\s+(?:bantu|membantu|hubungkan|kerjakan|buatkan|bikinkan|bangunkan|bantu\s+buat|bantu\s+bikin)\b/i,
  // "Saya bisa bikinin aplikasi inventory custom ..."
  /\b(?:aku|saya|kami|kita)\s+(?:bisa|siap)\s+(?:bikinin|buatin|bikin|buat)\b[^.!?\n]{0,50}\b(?:aplikasi|sistem|website|web|landing page|toko online|software)\b/i,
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

/**
 * Volunteer / unpaid-help requests (including "looking for a volunteer
 * developer" and "relawan") are community solicitations, not paid buyers.
 */
const VOLUNTEER_CAUSE_GUARD_PATTERNS: readonly RegExp[] = [
  /\b(?:looking for|need|needs|seeking|butuh|cari|mencari|minta)\s+(?:a\s+|an\s+|some\s+|seorang\s+|beberapa\s+)?(?:volunteer|volunteers|relawan|sukarelawan)\b/i,
  /\b(?:volunteer|volunteers|relawan|sukarelawan)\s+(?:developer|designer|web developer|web designer|programmer|engineer|team|help|website builder)\b/i,
  /\b(?:unpaid|pro\s+bono)\s+(?:developer|designer|web|website|work|role|project)\b/i,
];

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
  /\b(?:tips|cara|panduan|tutorial|belajar)\s+(?:bikin|buat|membuat|membangun|memilih|pakai|menggunakan|setting)\b[^.!?\n]{0,50}\b(?:website|web|landing page|aplikasi|sistem|inventory|inventaris|stok|stock|kasir|pos|erp|crm|barcode|excel|google sheets?|shopify|wordpress)\b/i,
  // Asking whether an existing product exists, not hiring someone to build one:
  // "Is there a website or app where old people need friends?"
  /^\s*is there (?:a|an) (?:website|web ?app|app|platform|tool|service)\b[^?]{0,100}\b(?:where|that|which)\b/i,
  // Marketing/discussion hooks aimed at business owners:
  // "Why do you not have a website for your business?"
  /\bwhy (?:do|don'?t) you (?:not )?(?:have|need)\b[^?]{0,100}\b(?:website|web ?site|web ?app|landing page|online store|e-?commerce)\b/i,
  // Engagement bait / game-like prompts that mention website options:
  /\bwhich one (?:will|would|do|did) you (?:pick|choose|prefer)\b/i,
  /\btipi\s+tipi\s+tap\b/i,
  // Self-serve or freebie hunting, not a paid buying request.
  /\bgratis(?:an)?\b/i,
  /\b(?:cari|nyari|minta)\b[^.!?\n]{0,30}\b(?:gratis|gratisan)\b/i,
  // Non-website design requests: "LOOKING FOR A LOGO DESIGNER"
  /\blooking for\s+(?:a\s+|an\s+)?(?:logo|graphic|brand|ui\/ux|thumbnail)\s+designers?\b/i,
  // Career/education posts that happen to mention e-commerce tools.
  /^\s*mau jadi\b/i,
  // Tool/agency promo about testing or replacing a site.
  /\bbuild the new (?:site|website) beside the old\b/i,
  // Self-showcase / maker posts: "I just vibecoded a web app", "Aku? Bikin browser..."
  /\b(?:i|we)\s+(?:just\s+)?(?:vibecoded|built|made|launched|shipped|created)\b[^.!?\n]{0,80}\b(?:web ?apps?|websites?|web ?sites?|apps?|sites?)\b/i,
  /\b(?:aku|gue|saya)\?\s+(?:bikin|buat)\b/i,
  /\b(?:bikin|buat|membuat)\s+(?:web|website|aplikasi|web ?app)\b[^.!?\n]{0,80}\b(?:pake|pakai|dengan)\s+(?:ai|chatgpt|claude|kotlin|flutter|react|next\.?js|laravel)\b/i,
  // Already-built showcases: "Gue minta bikinin personal website ... jadinya
  // begini. Sekarang udah online di febiyan.com"
  /\b(?:gue|aku|saya)\s+(?:minta\s+)?(?:dibikinin|dibuatkan|bikinin|buatin)\b[^.!?\n]{0,120}\b(?:jadinya|hasilnya|sekarang|udah|sudah)\b/i,
  /\b(?:jadinya|hasilnya|hasil akhirnya)\s+(?:begin[il]|kaya\s+gini|kayak\s+gini|seperti\s+ini|gini)\b/i,
  /\b(?:sekarang|kini)\s+(?:udah|sudah)\s+(?:online|live|launching|tayang|terpublish)\s+(?:di|at)\b/i,
  /\b(?:baru\s+)?(?:nyadar|sadar)\b[^.!?\n]{0,40}\b(?:claude|chatgpt|gemini|ai|cursor|lovable|v0|bolt)\b[^.!?\n]{0,60}\b(?:bisa|bikin|buat|membuat)\b/i,
  // Nonprofit / advocacy / cause requests for community help or public-data
  // trackers rather than a paid buyer request.
  /\bwe could use your help\b/i,
  /\b(?:public record|tracker)\b[^.!?\n]{0,100}\b(?:immigration|federal agents?|justice|trump|police|shot|killed)\b/i,
  // DIY how-to / publishing questions: "gimana caranya buat jadi URL / website"
  /\b(?:gimana|bagaimana)\s+caranya\b[^.!?\n]{0,100}\b(?:jadi|menjadi|deploy|hosting|publish|online|url|domain|akses|website)\b/i,
  /\bhow\s+(?:do i|to|can i)\b[^.!?\n]{0,80}\b(?:turn|convert|make|publish|deploy|host|put)\b[^.!?\n]{0,80}\b(?:url|website|web|online|domain|hosting)\b/i,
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
  const firstPersonBuyerNeed =
    FIRST_PERSON_BUYER_NEED.test(text) && !strongOffering;
  const askingForProvider = ASKING_FOR_PROVIDER_PATTERN.test(text);

  if (VOLUNTEER_CAUSE_GUARD_PATTERNS.some((pattern) => pattern.test(text))) {
    return {
      kind: "discussion",
      classification: "Not Relevant",
      reason: "asks for volunteers or unpaid help rather than a paid buyer request",
      explanation:
        "Not a buyer lead: the author is looking for volunteers or unpaid help instead of hiring or buying a service.",
    };
  }

  if (JOB_SEEKER_PATTERN.test(text) && !firstPersonBuyerNeed) {
    return {
      kind: "offering_service",
      classification: "Not Relevant",
      reason: "is looking for work rather than buying a service",
      explanation:
        "Not a buyer lead: the author is offering their own availability instead of requesting a service for their business.",
    };
  }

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
  // A direct first-person buying request protects against weaker discussion
  // patterns, but not against explicit non-buyer signals like freebie hunting.
  const explicitNonBuyerSignal = /\bgratis(?:an)?\b/i.test(text);
  if (matchesDiscussion && (!firstPersonBuyerNeed || explicitNonBuyerSignal)) {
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
  if (
    category === "Web Application Needed" &&
    (INVENTORY_APP.test(text) || inventorySignalCount(text) >= 3)
  ) {
    return "Needs a custom inventory or business app built";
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
  if (INVENTORY_APP.test(text) || inventorySignalCount(text) >= 3) {
    topics.push("inventory management");
    topics.push("web app");
  }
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
      : category === "Web Application Needed" &&
          (INVENTORY_APP.test(text) || inventorySignalCount(text) >= 2)
        ? "The author needs a custom inventory or business app built."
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

  // Clear negative, job, self-promotion, advice/how-to, and discussion posts
  // are classified locally without spending provider quota.
  if (detectNonBuyerGuard(text)) return analysis;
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
    DEVELOPER_NEED.test(text) ||
    INVENTORY_APP.test(text) ||
    inventorySignalCount(text) >= 2 ||
    (/\b(?:software|app|platform|tools?)\b/i.test(text) &&
      inventorySignalCount(text) >= 1) ||
    /\b(?:otomatisasi|automation|custom\s+(?:software|app|application|system)|software\s+custom|aplikasi\s+custom|sistem\s+custom|aplikasi\s+internal|sistem\s+internal)\b/i.test(
      text,
    );
  if (!hasBusinessOrWebSignal) return analysis;

  // With a business/web signal but no clear request, keep the ambiguous post
  // for the provider; only classify posts with no relevant signal locally.
  return null;
}

const REPLY_TEMPLATES: Record<LeadCategory, string> = {
  "Website Development Needed":
    "I can help develop a website that fits your business needs, from the design to the features you need.",
  "Website Redesign Needed":
    "I can help redesign your website so it looks cleaner and is easier to update.",
  "E-commerce Website Needed":
    "I can help develop an online store that fits your business needs.",
  "Web Application Needed":
    "I can help develop a custom web app that fits your business workflow.",
  "Looking for Web Developer":
    "I can help develop your website or web app based on what your project needs.",
  "General Business Discussion":
    "I can help develop a website or web app that fits your needs.",
  "Not Relevant":
    "I can help develop a website or web app that fits your needs.",
};

const REPLY_TEMPLATES_ID: Record<LeadCategory, string> = {
  "Website Development Needed":
    "Kebetulan saya bisa bantu develop website yang sesuai kebutuhan bisnis kakak.",
  "Website Redesign Needed":
    "Kebetulan saya bisa bantu redesign website kakak supaya tampilannya lebih rapi dan mudah diupdate.",
  "E-commerce Website Needed":
    "Kebetulan saya bisa bantu develop website toko online yang sesuai kebutuhan bisnis kakak.",
  "Web Application Needed":
    "Kebetulan saya bisa bantu develop aplikasi web custom sesuai alur bisnis kakak.",
  "Looking for Web Developer":
    "Kebetulan saya bisa bantu develop website atau aplikasi web sesuai kebutuhan proyek kakak.",
  "General Business Discussion":
    "Kebetulan saya bisa bantu develop website atau aplikasi web sesuai kebutuhan kakak.",
  "Not Relevant":
    "Kebetulan saya bisa bantu develop website atau aplikasi web sesuai kebutuhan kakak.",
};

const DEMO_OFFER_ID =
  "Saya bisa bantu buatkan free demo dulu sesuai kebutuhan bisnis kakak. Kalau tertarik, boleh DM ya kak, kita ngobrol santai dulu 😊";
const DEMO_OFFER_EN =
  "I can put together a free demo first based on your business needs. If you're interested, feel free to DM me so we can chat casually 😊";

const F_AND_B_BUSINESS =
  /\b(?:f&b|fnb|food\s*(?:&|and)\s*beverage|makanan\s*(?:&|dan)?\s*minuman|kuliner|restoran|restaurant|cafe|kafe|kedai|warung|rumah\s*makan|coffee\s*shop|bakery|toko\s*kue|katering|catering|food\s*truck|booth)\b/i;

const POS_BUSINESS =
  /\b(?:kasir|point\s*of\s*sale|pos|mesin\s*kasir|aplikasi\s*kasir|sistem\s*kasir)\b/i;

const QRIS_PAYMENT = /\bqris\b/i;
const CASH_PAYMENT = /\b(?:cash|tunai|uang\s*tunai)\b/i;
const EXTERNAL_PAYMENT_INTEGRATION =
  /\b(?:qris|payment\s*gateway|midtrans|xendit|e-?wallet|integrasi\s*pembayaran)\b/i;

const INDONESIAN_TEXT_MARKER =
  /\b(yang|dan|untuk|dengan|saya|aku|kami|kita|butuh|membutuhkan|ingin|mau|pengen|tidak|gak|nggak|enggak|belum|bisa|ada|di|ke|dari|ini|itu|jasa|bisnis|usaha|toko|harga|biaya|pembuatan|bikin|buat|rekomendasi|cari|mencari|lowongan|loker|kirim|dong|kak|min|nya)\b/i;

function looksIndonesian(text: string): boolean {
  return INDONESIAN_TEXT_MARKER.test(text);
}

function appProductLabel(
  text: string,
  indonesian: boolean,
  category: LeadCategory,
): string {
  const explicitInventoryApp =
    /\b(?:aplikasi|sistem|software|app)\s+(?:inventory|inventaris(?:asi)?|inventori|stok|stock|gudang|warehouse)\b|\b(?:manajemen|management)\s+(?:stok|stock|inventory|inventaris)\b/i.test(
      text,
    );
  const hasStockWords =
    /\b(?:inventory|inventaris|inventori|persediaan|stok|stock|gudang|warehouse|sku|barcode)\b/i.test(
      text,
    );
  const hasEcommerce =
    category === "E-commerce Website Needed" || ECOMMERCE.test(text);
  if (hasEcommerce && !explicitInventoryApp) {
    return indonesian ? "website toko online custom" : "custom online store";
  }
  if (explicitInventoryApp) {
    return indonesian ? "aplikasi inventory custom" : "custom inventory app";
  }
  if (POS_BUSINESS.test(text)) {
    if (indonesian) {
      return F_AND_B_BUSINESS.test(text)
        ? "aplikasi POS khusus F&B"
        : "aplikasi kasir/POS custom";
    }
    return F_AND_B_BUSINESS.test(text)
      ? "F&B POS app"
      : "custom POS app";
  }
  if (INVENTORY_APP.test(text) && hasStockWords) {
    return indonesian ? "aplikasi inventory custom" : "custom inventory app";
  }
  if (/\b(?:booking|reservasi|reservation|appointment|jadwal)\b/i.test(text)) {
    return indonesian ? "sistem booking custom" : "custom booking system";
  }
  if (hasEcommerce) {
    return indonesian ? "website toko online custom" : "custom online store";
  }
  if (/\b(?:crm|pelanggan|customer|member)\b/i.test(text)) {
    return indonesian ? "aplikasi CRM/member custom" : "custom CRM app";
  }
  return indonesian ? "aplikasi web custom" : "custom web app";
}

/**
 * Builds a reply that mirrors the buyer's exact feature list for custom
 * business apps (inventory, POS, booking, etc.), matching the natural
 * "Halo kak!" consultation style instead of a generic website pitch.
 */
function buildCustomBusinessAppReply(input: {
  content: string;
  category: LeadCategory;
  handle: string;
}): string | null {
  const isAppCategory =
    input.category === "Web Application Needed" ||
    input.category === "E-commerce Website Needed";
  const isInventoryPost =
    INVENTORY_APP.test(input.content) ||
    inventorySignalCount(input.content) >= 3;
  if (!isAppCategory && !isInventoryPost) return null;
  const features = detectBusinessAppFeatures(input.content);
  const indonesian = looksIndonesian(input.content);
  const product = appProductLabel(input.content, indonesian, input.category);
  const isPosProduct =
    POS_BUSINESS.test(input.content) && /\bpos\b/i.test(product);
  const hasQris = QRIS_PAYMENT.test(input.content);
  const hasCash = CASH_PAYMENT.test(input.content);
  const separateQrisCash = Boolean(
    features.some((feature) => feature.key === "payment") && hasQris && hasCash,
  );
  const externalIntegration = EXTERNAL_PAYMENT_INTEGRATION.test(input.content);
  const excluded = new Set<string>();
  if (separateQrisCash) excluded.add("payment");
  if (isPosProduct) excluded.add("pos");
  const remainingFeatures = features
    .filter((feature) => !excluded.has(feature.key))
    .map((feature) => (indonesian ? feature.idLabel : feature.enLabel));
  const greeting = indonesian
    ? input.handle
      ? `Halo kak @${input.handle}!`
      : "Halo kak!"
    : input.handle
      ? `Hi @${input.handle}!`
      : "Hi there!";
  const paymentClause = separateQrisCash
    ? indonesian
      ? " dengan metode pembayaran terpisah antara QRIS dan cash"
      : " with separate QRIS and cash payment tracking"
    : "";
  const integrationSentence = externalIntegration
    ? indonesian
      ? "Untuk QRIS eksternal juga bisa kita diskusikan integrasinya, jadi transaksi tetap tercatat otomatis di sistem."
      : "For external QRIS, we can also discuss the integration so transactions are still recorded automatically in the system."
    : null;
  const demoOffer = indonesian ? DEMO_OFFER_ID : DEMO_OFFER_EN;
  const article =
    !indonesian &&
    (/^[aeiou]/i.test(product) || /^f&b/i.test(product))
      ? "an"
      : "a";

  const build = (featureCount: number, includeIntegration: boolean): string => {
    const featureList = remainingFeatures
      .slice(0, featureCount)
      .join(", ");
    const featureClause = featureList
      ? indonesian
        ? separateQrisCash
          ? `, serta fitur ${featureList}`
          : ` dengan fitur ${featureList}`
        : separateQrisCash
          ? `, plus ${featureList}`
          : ` with ${featureList}`
      : "";
    const lead = indonesian
      ? `${greeting} Kebetulan saya bisa bantu develop ${product}${paymentClause}${featureClause}.`
      : `${greeting} I can help develop ${article} ${product}${paymentClause}${featureClause}.`;
    const firstParagraph =
      includeIntegration && integrationSentence
        ? `${lead} ${integrationSentence}`
        : lead;
    return `${firstParagraph}\n${demoOffer}\nPortfolio: ${PORTFOLIO_URL}`;
  };

  // Try the complete tailored reply first, then drop optional features (and
  // finally the integration note) so the important pitch and link always fit.
  for (let count = remainingFeatures.length; count >= 0; count--) {
    const candidate = build(count, externalIntegration);
    if (candidate.length <= THREADS_REPLY_MAX_CHARS) {
      return ensurePortfolioLink(candidate, THREADS_REPLY_MAX_CHARS);
    }
  }
  for (let count = remainingFeatures.length; count >= 0; count--) {
    const candidate = build(count, false);
    if (candidate.length <= THREADS_REPLY_MAX_CHARS) {
      return ensurePortfolioLink(candidate, THREADS_REPLY_MAX_CHARS);
    }
  }
  return ensurePortfolioLink(build(0, false), THREADS_REPLY_MAX_CHARS);
}

export function generateHeuristicReply(input: {
  category: LeadCategory;
  input: AnalyzeInput;
}): string {
  const handle = (input.input.authorIdentifier ?? "")
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9._]/g, "")
    .slice(0, 30);
  const customAppReply = buildCustomBusinessAppReply({
    content: input.input.content,
    category: input.category,
    handle,
  });
  if (customAppReply) return customAppReply;
  const useIndonesian = looksIndonesian(input.input.content);
  const greeting = useIndonesian
    ? `Halo kak${handle ? ` @${handle}` : ""}!`
    : `Hi${handle ? ` @${handle}` : ""}!`;
  const body = (
    useIndonesian ? REPLY_TEMPLATES_ID : REPLY_TEMPLATES
  )[input.category];
  const demoOffer = useIndonesian ? DEMO_OFFER_ID : DEMO_OFFER_EN;
  const full = `${greeting} ${body}\n${demoOffer}\nPortfolio: ${PORTFOLIO_URL}`;
  return ensurePortfolioLink(full, THREADS_REPLY_MAX_CHARS);
}
