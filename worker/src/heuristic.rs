//! Deterministic local heuristic ported from `lib/ai/heuristic.ts`.
//!
//! Mirrors the TypeScript prefilter, content-aware guards, scoring, fallback
//! analysis, and reply generation using Rust `regex`. The two JS patterns
//! that used lookarounds are evaluated with small helpers instead.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::{Regex, RegexSet};

use crate::ai::{compute_lead_score, ensure_portfolio_link, AiAnalysis};
use crate::post_language::detect_post_language;

pub const PORTFOLIO_URL: &str = "https://alfikriportfolio.vercel.app/";
const REPLY_MAX_CHARS: usize = 500;
/// Bounded per-isolate caches for deterministic heuristic results. Isolates
/// are reused across requests, so caching here avoids repeating expensive
/// regex work while keeping memory bounded (the cache is cleared on overflow).
const HEURISTIC_CACHE_MAX_ENTRIES: usize = 256;

thread_local! {
    /// Keyed by normalized text.
    static NON_BUYER_GUARD_CACHE: RefCell<BTreeMap<String, Option<NonBuyerGuard>>> =
        RefCell::new(BTreeMap::new());
    /// Keyed by raw post content; stores analysis without generated reply.
    static HEURISTIC_BASE_CACHE: RefCell<BTreeMap<String, AiAnalysis>> =
        RefCell::new(BTreeMap::new());
    /// Keyed by raw post content; stores prefilter result (reply-free).
    static PREFILTER_CACHE: RefCell<BTreeMap<String, Option<AiAnalysis>>> =
        RefCell::new(BTreeMap::new());
}

fn insert_bounded<V>(map: &mut BTreeMap<String, V>, key: &str, value: V) {
    if map.len() >= HEURISTIC_CACHE_MAX_ENTRIES {
        map.clear();
    }
    map.insert(key.to_string(), value);
}

fn cached_guard(text: &str) -> Option<NonBuyerGuard> {
    if let Some(cached) = NON_BUYER_GUARD_CACHE.with(|cell| cell.borrow().get(text).cloned()) {
        return cached;
    }
    let result = detect_non_buyer_guard_normalized(text);
    NON_BUYER_GUARD_CACHE.with(|cell| insert_bounded(&mut cell.borrow_mut(), text, result.clone()));
    result
}

fn cached_base_analysis(content: &str) -> AiAnalysis {
    if let Some(cached) = HEURISTIC_BASE_CACHE.with(|cell| cell.borrow().get(content).cloned()) {
        return cached;
    }
    let text = normalize_text(content);
    let analysis = analyze_heuristic_normalized(content, None, &text, false);
    HEURISTIC_BASE_CACHE.with(|cell| {
        insert_bounded(&mut cell.borrow_mut(), content, analysis.clone())
    });
    analysis
}

fn compile(pattern: &str) -> Regex {
    Regex::new(pattern).unwrap_or_else(|error| panic!("invalid heuristic regex ({error}): {pattern}"))
}

macro_rules! pattern {
    ($name:ident, $source:expr) => {
        fn $name() -> &'static Regex {
            static RE: LazyLock<Regex> = LazyLock::new(|| compile(concat!("(?i)", $source)));
            &RE
        }
    };
}

pattern!(
    negative_need,
    r#"\b(don'?t|do not|doesn'?t|does not|never|tidak|nggak|ngga|enggak|gak|ga|belum)\s+(?:really\s+|benar-benar\s+|terlalu\s+)?(?:need|needs|perlu|butuh|membutuhkan)\b[^.!?]{0,70}\b(website|web site|site|situs|situs web|landing page|web app|aplikasi web)\b"#
);
pattern!(
    redesign,
    r#"\b(redesign|redesigning|redesain|revamp|refresh|remake|rombak|overhaul|perbarui|perbaharui|ganti tampilan|ubah tampilan)\b"#
);
pattern!(
    website_term,
    r#"\b(website|web site|landing page|company profile|profil perusahaan|webpage|web page|laman web|halaman web|wordpress site|situs wordpress|product catalog|katalog produk|web presence|situs(?: web)?)\b"#
);
pattern!(
    ecommerce,
    r#"\b(e-?commerce|online store|online shop|toko online|toko daring|olshop|lapak online|jualan online|jual online|berjualan online|sell(?:ing)? online|shopify|woocommerce|checkout|product catalog|katalog produk|marketplace)\b"#
);
pattern!(
    web_app,
    r#"\b(web ?apps?|web application|aplikasi|aplikasi web|sistem|saas|dashboard|booking system|sistem booking|sistem reservasi|sistem pemesanan|sistem informasi|sistem internal|aplikasi internal|member portal|member area|members area|membership area|client portal|portal klien|internal (?:web )?app|inventory (?:system|app)|sistem inventaris|aplikasi inventaris|purchase orders|visit reports|point of sale|aplikasi kasir|sistem kasir|pos|kasir|erp|crm|aplikasi absensi|sistem absensi|booking online)\b"#
);
pattern!(
    inventory_app,
    r#"\b(?:inventory(?:\s+(?:management|system|app|application|software))?|inventaris(?:asi)?|inventori|persediaan(?:\s+barang)?|manajemen\s+stok|sistem\s+stok|aplikasi\s+stok|aplikasi\s+inventory|sistem\s+inventory|aplikasi\s+inventaris|sistem\s+inventaris|aplikasi\s+gudang|sistem\s+gudang|stock\s+management|warehouse\s+management|stock\s+opname|stok\s+opname|stock\s+in\s*\/?\s*out|stok\s+masuk\s*\/?\s*keluar|aplikasi\s+kasir|sistem\s+kasir|point\s+of\s+sale|purchase\s+orders?|batch\s+po|sku|barcode|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|erp|crm|software\s+custom|custom\s+(?:software|app|application|system)|aplikasi\s+custom|sistem\s+custom|aplikasi\s+internal|sistem\s+internal|otomatisasi\s+(?:stok|inventory|bisnis|usaha))\b"#
);
pattern!(
    inventory_feature_signal,
    r#"\b(?:inventory|inventaris|inventori|persediaan|stok|stock|sku|barcode|qr\s*code|purchase\s*order|batch\s*po|po|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|multi[-\s]?cabang|multi[-\s]?gudang|gudang|warehouse|stock\s*opname|stok\s*opname|kadaluarsa|kedaluwarsa|expired|supplier|pemasok|laporan|report|kasir|point\s*of\s*sale|invoice|struk|faktur|notifikasi|alert|barang\s*(?:masuk|keluar)|harga\s*grosir|otomatisasi|automation)\b"#
);
pattern!(
    custom_build_request,
    r#"\b(?:bikinin|bikinkan|buatin|buatkan|dibuatkan|dibikinin|mau\s+bikin|ingin\s+bikin|pengen\s+bikin|mau\s+buat|ingin\s+buat|pengen\s+buat|minta\s+dibuatkan|jasa\s+pembuatan|custom|build|create|develop|developing|make|otomatisasi|automation)\b"#
);
pattern!(
    how_to_cue,
    r#"^(?:cara|tips|tutorial|panduan|belajar|how to|gimana cara)\b|\b(?:cara|tutorial|tips|panduan|belajar)\s+(?:bikin|buat|membuat|membangun|memakai|pakai|menggunakan|setting|memilih|install)\b"#
);
pattern!(
    developer_need,
    r#"\b(?:looking for|looking to hire|hiring|need|need to hire|searching for|recommend(?:ations?)? for|can anyone recommend|does anyone know|anyone know|know a|butuh|membutuhkan|perlu|cari|mencari|sedang cari|lagi cari|rekomendasi|minta rekomendasi)\b[^.!?]{0,60}\b(?:web developer|developer|pengembang web|pengembang aplikasi|programmer|pemrogram|freelancer|dev team|tim developer|dev shop|software developer|software engineer|web programmer|programmer web)\b"#
);
pattern!(
    need_then_website,
    r#"\b(?:need|needs|need help|looking for|looking to|want|wants|searching for|hire|hiring|recommend(?:ations?)? for|anyone know(?: a| any)?|is there anyone|who can|who should we talk to|adakah|ada yang|bisa bantu|butuh|membutuhkan|perlu|mau|ingin|pengen|pingin|cari|mencari|carikan|bikin|bikinin|bikinkan|buatkan)\b[^.!?]{0,70}\b(?:website|web site|landing page|company profile|profil perusahaan|webpage|web page|wordpress site|situs wordpress|situs|situs web|laman web|halaman web|aplikasi web|web app|webapp|toko online|online store|web)\b"#
);
pattern!(
    website_then_need,
    r#"\b(?:website|web site|landing page|site|situs|situs web|web ?apps?|aplikasi(?: web)?|sistem)\b[^.!?]{0,50}\b(?:needs?|looking for|help us|help me|butuh|membutuhkan|perlu|perlu dibuat|perlu dibuatkan|minta dibuatkan|minta bikin|mau dibuatkan|ingin dibuatkan|pengen dibuatkan|sedang dicari|dicari)\b"#
);
pattern!(
    business_terms,
    r#"\b(business|businesses|startup|company|brand|marketing|sales|customers?|seo|ads|social media|content|freelanc\w*|agency|client|clients|pricing|price|project|shopify|store|website|landing page|app|product|service|services|design|bisnis|usaha|umkm|perusahaan|merek|pemasaran|penjualan|pelanggan|klien|iklan|promosi|konten|agensi|proyek|produk|layanan|jasa|toko|warung|kafe|cafe|restoran|restaurant|klinik|bengkel|salon|studio|platform|aplikasi|situs|desain|organisasi|komunitas|sekolah|kampus)\b"#
);
pattern!(
    hesitation,
    r#"\b(thinking about|not sure|worth it|for now|maybe|considering|explain the difference|change my mind|just curious|probably|belum yakin|masih ragu|ragu|pertimbangkan|mempertimbangkan|pikir-pikir|mikir|tanya dulu|tanya-tanya|penasaran|ingin tahu|mau tahu)\b"#
);
pattern!(
    negative_dev_activity,
    r#"\b(finally shipped|we shipped|just shipped|i built|we built|my side project|learned a lot|baru saja rilis|sudah rilis|baru rilis|baru saja launch|baru launch|proyek sampingan|side project|akhirnya rilis|akhirnya jadi juga)\b"#
);
pattern!(
    strong_need,
    r#"\b(need|needs|looking for|looking to|hiring|want|wants|searching for|recommend(?:ations?)? for|who can help|who should we talk to|please dm|dm me|drop your portfolio|is there anyone|butuh|membutuhkan|perlu|mencari|cari|ingin|mau|pengen|pingin|rekomendasi|minta rekomendasi|bisa bantu|ada yang bisa|lowongan|loker|dibutuhkan|dicari|kirim cv|bikinin|bikinkan|buatin|buatkan|dibuatkan|dibikinin)\b"#
);
pattern!(
    urgency,
    r#"\b(?:asap|secepatnya|segera|urgent|this month|next month|this week|next week|start early|start asap|end of january|deadline|timeline|launch(?:ing)?|rilis|bulan ini|bulan depan|minggu ini|minggu depan|akhir bulan|awal bulan|akhir tahun|target|sebelum (?:lebaran|hari raya|natal|tahun baru|bulan|akhir)|dibutuhkan segera|butuh cepat|by (?:january|february|march|april|may|june|july|august|september|october|november|december)|before (?:our|the|next))\b|\b\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:weeks?|months?|days?|minggu|bulan|hari)\b"#
);
pattern!(
    budget,
    r#"\b(?:budget|anggaran|price|pricing|harga|tarif|biaya|idr|rp|juta|ribuan?|jt|rb|million|usd|pay|bayar|quote|penawaran|cost|approved|disetujui|cash|transfer|dp)\b|\$"#
);
pattern!(
    concrete_detail,
    r#"\b(?:\d+\s*(?:-|to|sampai|hingga)?\s*\d*\s*(?:pages?|halaman|weeks?|minggu|months?|bulan|days?|hari|branches|cabang|users|pengguna|beta users|million|juta|idr)|payment gateway|midtrans|xendit|qris|booking form|form booking|reservation form|form reservasi|form pemesanan|appointment reminders?|pengingat (?:janji|booking|reservasi)|offline mode|mode offline|figma|dashboard|billing|login|checkout|keranjang|variants|varian|vouchers|voucher|tracking page|halaman tracking|multilingual|multi bahasa|multibahasa|portfolio|portofolio|cms|migration|migrasi|reminders?|pengingat|inventory(?:\s+(?:management|system|app|application|software))?|inventaris(?:asi)?|inventori|persediaan(?:\s+barang)?|purchase\s+orders?|batch\s*po|whatsapp|product catalog|katalog produk|company profile|profil perusahaan|project gallery|galeri proyek|menu|location map|peta lokasi|ongkir|pengiriman|pembayaran|payment|notifikasi|notification|laporan|report|integrasi|integration|otentikasi|barcode|struk|receipt|langganan|subscription|stok\s*(?:masuk|keluar|in|out)(?:\s*(?:\/|dan|and|-|sampai|hingga)\s*(?:keluar|masuk|out|in))?|stok(?:\s*(?:barang|real[-\s]?time|minimum|menipis|opname))?|stock(?:\s*(?:in|out|opname|real[-\s]?time|level))?|real[-\s]?time\s*(?:stok|stock)|sku|stock\s*opname|stok\s*opname|scan\s*(?:barcode|qr)|batch\s*po|multi[-\s]?user|multi[-\s]?harga|multi[-\s]?price|multi[-\s]?cabang|multi[-\s]?gudang|gudang|warehouse|supplier|pemasok|kadaluarsa|kedaluwarsa|expired|alert|hak\s*akses|user\s*role|qris|midtrans|xendit|kasir|point\s*of\s*sale|erp|crm|aplikasi\s*custom|sistem\s*custom|otomatisasi|automation|harga\s*grosir)\b"#
);
pattern!(
    opportunity_cue,
    r#"\b(any recommendations?|anyone|recommend\w*|who can help|who should we talk to|dm me|drop your portfolio|is there anyone|please only recommend|can anyone|where do i start|rekomendasi|rekomen|saran|bisa bantu|boleh bantu|hubungi|kontak|share pengalaman|menurut)\b|\?"#
);
pattern!(
    job_posting,
    r#"\b(?:hiring|now hiring|we are hiring|job opening|open position|open role|lowongan|loker|vacancy|vacancies|recruitment|rekrutmen|merekrut|dibutuhkan|dicari|butuh karyawan|mencari kandidat|cari kandidat|membuka lowongan|buka lowongan|kirim cv|send (?:your )?cv|apply now|apply via|join our team|bergabung dengan tim)\b"#
);
pattern!(
    job_seeker_base,
    r#"\b(?:open to work|#opentowork|looking for (?:a |an )?(?:job|work|role|position|employment|opportunity)|seeking (?:a |an )?(?:job|work|role|position|employment|opportunity)|job seeker|fresh graduate|(?P<seek1>mencari (?:kerja|pekerjaan|lowongan))|(?P<seek2>cari kerja)|butuh kerja|sedang mencari kerja|lamaran kerja)\b"#
);
pattern!(
    job_seeker_sama_suffix,
    r#"^\s*sama"#
);
pattern!(
    offering_service,
    r#"\b(?:open for (?:work|project|projects|commission|hire)|open commission|hire me|dm me for|saya (?:buka )?jasa|kami (?:buka )?jasa|(?:saya|kami|kita) (?:menyediakan|menawarkan|membuka) jasa|menyediakan jasa|menerima jasa|terima jasa|menerima (?:order|pesanan|proyek|pembuatan)|terima (?:order|pesanan|proyek|pembuatan)|we build (?:websites|web apps|apps)|i build (?:websites|web apps|apps)|freelance (?:web|website|developer|designer) available)\b"#
);
pattern!(
    needs_service,
    r#"\b(?:butuh|membutuhkan|need|needs|looking for|cari|mencari|want|ingin|pengen|who can help|anyone know|recommend(?:ation|ations)?|rekomendasi|butuh bantuan|minta rekomendasi)\b"#
);
pattern!(
    discourse,
    r#"^(?:diskusi|apakah|menurut|pendapat|opini|hot take|bahas|membahas|info tentang)\b"#
);
pattern!(
    first_person_buyer_need,
    r#"\b(?:i|we|saya|aku|kami|kita)(?:'m|'re|\s+(?:am|are))?\b(?:\s+(?:really|badly|urgently|also|just|only|cuma|lagi|sedang)){0,2}\s+(?P<verb>need|needs|want|wants|butuh|membutuhkan|perlu|ingin|mau|pengen|pingin|looking for|searching for|cari|mencari|bikinin|bikinkan|buatkan|buatin)\b[^.!?]{0,100}\b(?:website|web ?site|web ?apps?|aplikasi|sistem|software|inventory|inventaris|inventori|stok|stock|gudang|warehouse|sku|barcode|kasir|pos|erp|crm|otomatisasi|automation|landing page|online store|toko online|e-?commerce|situs|web|developer|designer|desainer|programmer|jasa)\b"#
);
pattern!(
    first_person_negative_follow,
    r#"^\s+(?:\d+\s+)?(?:clients?|customers?|work|projects?|orders?|leads?|klien|pelanggan|proyek|order|pesanan|freelancers?|partners?)"#
);
pattern!(
    strong_offering_override,
    r#"\b(?:(?:bikinin|bikinkan|buatin|buatkan)\s+(?:website|web|landing page|aplikasi)\b[^.!?\n]{0,40}\bgratis\b|(?:buka|membuka)\s+jasa\b)"#
);
pattern!(
    asking_for_provider,
    r#"\b(?:dm|message|text|chat|contact|wa|whatsapp|hubungi|kirim|send)\b[^.!?\n]{0,25}\b(?:portfolio|portofolio|cv|resume|rate|rates|price|pricing|quote|penawaran|harga|estimasi)\b|\b(?:dm|message|text|contact|hubungi)\s+(?:me|us|aja)\s+(?:your|ur)\b|\b(?:dm|message|text|contact|hubungi)\s+(?:me|us|aja)\b[^.!?\n]{0,25}\b(?:if you can|if you'?re able|if available|to help|with (?:this|the) (?:project|job|build|website))\b"#
);
pattern!(
    jasa_offering,
    r#"\b(?:jasa|layanan)\s+(?:pembuatan\s+)?(?:website|web|landing page|desain|aplikasi|toko online)\b"#
);
pattern!(
    buyer_inquiry_cue,
    r#"\b(?:butuh|membutuhkan|perlu|cari|mencari|dicari|rekomendasi|rekomendasiin|saran|ada(?: gak| ga|kah)? yang|adakah|ingin|mau|pengen|pingin|tolong|bisa bantu)\b"#
);
pattern!(
    developer_term,
    r#"\b(web developer|developer web|dev web|developer|pengembang web|pengembang aplikasi|programmer|programmer web|web programmer|pemrogram|software engineer|software developer|frontend|front-end|backend|back-end|full stack|fullstack|full-stack|tim developer|software house|agensi web)\b"#
);
pattern!(
    gratis,
    r#"\bgratis(?:an)?\b"#
);
pattern!(
    seller_indonesia_help,
    r#"\b(?:i|we)\s+(?:bisa|siap)\s+(?:bantu|kerjakan|buatkan)\b"#
);
pattern!(
    open_for_work_alt,
    r#"\b(?:open for (?:work|project|projects|commission|freelance)|open commission|hire me|dm me for|available for (?:work|freelance|projects?))\b"#
);
pattern!(
    prefilter_signal_soft,
    r#"\b(?:software|app|platform|tools?)\b"#
);
pattern!(
    prefilter_signal_custom,
    r#"\b(?:otomatisasi|automation|custom\s+(?:software|app|application|system)|software\s+custom|aplikasi\s+custom|sistem\s+custom|aplikasi\s+internal|sistem\s+internal)\b"#
);

pattern!(
    f_and_b_business,
    r#"\b(?:f&b|fnb|food\s*(?:&|and)\s*beverage|makanan\s*(?:&|dan)?\s*minuman|kuliner|restoran|restaurant|cafe|kafe|kedai|warung|rumah\s*makan|coffee\s*shop|bakery|toko\s*kue|katering|catering|food\s*truck|booth)\b"#
);
pattern!(
    pos_business,
    r#"\b(?:kasir|point\s*of\s*sale|pos|mesin\s*kasir|aplikasi\s*kasir|sistem\s*kasir)\b"#
);
pattern!(qris_payment, r#"\bqris\b"#);
pattern!(cash_payment, r#"\b(?:cash|tunai|uang\s*tunai)\b"#);
pattern!(
    external_payment_integration,
    r#"\b(?:qris|payment\s*gateway|midtrans|xendit|e-?wallet|integrasi\s*pembayaran)\b"#
);
pattern!(
    explicit_inventory_app,
    r#"\b(?:aplikasi|sistem|software|app)\s+(?:inventory|inventaris(?:asi)?|inventori|stok|stock|gudang|warehouse)\b|\b(?:manajemen|management)\s+(?:stok|stock|inventory|inventaris)\b"#
);
pattern!(
    has_stock_words,
    r#"\b(?:inventory|inventaris|inventori|persediaan|stok|stock|gudang|warehouse|sku|barcode)\b"#
);
pattern!(
    booking_terms,
    r#"\b(?:booking|reservasi|reservation|appointment|jadwal)\b"#
);
pattern!(crm_customer, r#"\b(?:crm|pelanggan|customer|member)\b"#);
pattern!(
    existing_product_question,
    r#"^is there (?:a|an) (?:website|web ?app|app|platform|tool|service)\b"#
);
pattern!(
    indonesian_fallback_cue,
    r#"\b(yang|dan|untuk|dengan|saya|aku|kami|kita|butuh|membutuhkan|ingin|mau|pengen|tidak|gak|nggak|enggak|belum|bisa|ada|di|ke|dari|ini|itu|jasa|bisnis|usaha|toko|harga|biaya|pembuatan|bikin|buat|rekomendasi|cari|mencari|lowongan|loker|kirim|dong|kak|min|nya)\b"#
);
pattern!(
    ecommerce_need_or_move,
    r#"\b(want to|wants to|opening an|move to|moving to|start selling|selling online|rebuild)\b"#
);
pattern!(
    build_request_signal,
    r#"\b(build|building|launching|custom|our booking system|falling apart|on excel|spreadsheets|want)\b"#
);
pattern!(landing_page_term, r#"\blanding page\b"#);
pattern!(jasa_term, r#"\bjasa\b"#);
pattern!(pos_word, r#"\bpos\b"#);
pattern!(
    logo_design_term,
    r#"\b(logo|desain logo|logo design)\b"#
);
pattern!(
    graphic_design_term,
    r#"\b(desain grafis|graphic design)\b"#
);
pattern!(
    digital_marketing_term,
    r#"\b(seo|digital marketing|pemasaran digital|iklan online|social media|media sosial|sosmed|instagram|tiktok)\b"#
);

fn compile_set(sources: &[&str]) -> RegexSet {
    RegexSet::new(sources.iter().map(|source| format!("(?i){source}")))
        .unwrap_or_else(|error| panic!("invalid heuristic regex set ({error})"))
}

fn seller_offering_guard_patterns() -> &'static RegexSet {
    static SET: LazyLock<RegexSet> = LazyLock::new(|| {
        compile_set(&[
            r#"\b(?:cek|check|klik|click|kunjungi|visit|lihat)\b[^.!?\n]{0,25}\b(?:di|in)\s+(?:bio|profil|profile)\b"#,
            r#"\blink\s+(?:ada\s+)?(?:di|in)\s+(?:bio|profil|profile)\b"#,
            r#"\b(?:butuh|mau|ingin|need|want|looking for)\b[^.!?\n]{0,80}\?\s*(?:cek|check|klik|click|kunjungi|visit|lihat|link|tautan)\b[^.!?\n]{0,30}\b(?:bio|profil|profile|link|tautan|website|portofolio)\b"#,
            r#"\b(?:need|needs|want|wants|looking for)\b[^.!?\n]{0,80}\?\s*(?:just\s+|pls\s+|please\s+)?(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|now|for|aja)\b"#,
            r#"\b(?:if|kalau|kalo)\s+(?:you|kamu|anda|kalian)\s+(?:need|needs|want|wants|butuh|mau|ingin|pengen|pingin)\b[^.!?\n]{0,100}\b(?:dm|message|text|inbox|chat|contact|wa|whatsapp|hubungi)\s+(?:me|us|kami|aja)\b"#,
            r#"\b(?:i|we)\s+(?:build|create|design|develop|make)\b[^.!?\n]{0,60}\b(?:websites?|web ?apps?|landing pages?|online stores?|e-?commerce (?:sites?|websites?|stores?|shops?)|web applications?)\b"#,
            r#"\bdo you need (?:a |an )?(?:new )?(?:website|web ?site|web ?app|landing page|online store|e-?commerce(?: website)?)\b"#,
            r#"\b(?:need|want)\s+(?:a|an)?\s*(?:new\s+|professional\s+|modern\s+|custom\s+)?(?:website|web ?site|web ?app|landing page|online store|e-?commerce(?: website)?|app|application)\b[^.!?\n]{0,60}\bfor your\b"#,
            r#"\bget it live within\b"#,
            r#"\bwe(?:'ve| have)?\s+got\s+(?:you|u)\s+covered\b"#,
            r#"\bstart your (?:online store|online shop|e-?commerce|website|web ?site|web ?app|landing page)\b"#,
            r#"\blet'?s build your (?:online store|online shop|e-?commerce|website|web ?site|web ?app|landing page)\b"#,
            r#"\b(?:company|agency|studio|team|business|freelancer)\s+that\s+(?:builds?|creates?|designs?|develops?|makes?)\s+(?:websites?|web ?sites?|web ?apps?|landing pages?|online stores?|e-?commerce)\b"#,
            r#"\bwe(?:'re| are)\b[^.!?\n]{0,60}\b(?:digital marketing|web (?:design|development)|software|marketing|creative|design)\s+(?:agency|studio|company|firm)\b"#,
            r#"\bwe help (?:local )?businesses (?:get|grow|reach|attract)\b"#,
            r#"\bwhat'?s stopping you from (?:getting|building|launching|starting)\b"#,
            r#"\bif you need any,\s*let'?s connect\b"#,
            r#"\bkonsultasi gratis\b"#,
            r#"\b(?:aku|saya|kami|kita)\s+bantu\b"#,
            r#"\blooking for (?:web |website |design |development )?projects\b"#,
            r#"\bwe can help\b"#,
            r#"\b(?:iklankan|promosikan)\s+(?:bisnis|usaha|produk)\b"#,
            r#"\bpunya ide (?:aplikasi|website|web|project|proyek)\b[^\n]{0,120}\bdm\b"#,
            r#"\b(?:i'?m|i am|we'?re|we are)\s+opening\s+up\b"#,
            r#"\bpunya visi (?:menuju|untuk|menjadi)\b"#,
            r#"\b(?:tutorial )?daftar via dm\b"#,
            r#"\b(?:i|we)\s+(?:got|have|found)\b[^.!?\n]{0,50}\b(?:developer|designer|programmer|dev team|team)\b"#,
            r#"\b(?:aku|saya|kami|kita)\s+(?:bisa|siap)\s+(?:bantu|membantu|hubungkan|kerjakan|buatkan|bikinkan|bangunkan|bantu\s+buat|bantu\s+bikin)\b"#,
            r#"\b(?:aku|saya|kami|kita)\s+(?:bisa|siap)\s+(?:bikinin|buatin|bikin|buat)\b[^.!?\n]{0,50}\b(?:aplikasi|sistem|website|web|landing page|toko online|software)\b"#,
            r#"\b(?:aku|saya|kami|kita)\s+(?:buka|membuka|menerima|menyediakan|menawarkan)\s+(?:jasa|order|pesanan|proyek|project|commission)\b"#,
            r#"\b(?:open|buka|terima|menerima)\s+(?:jasa|order|pesanan|commission|proyek|project)\b"#,
            r#"\b(?:my|our)\s+(?:client|clients|customers?)\b[^.!?\n]{0,120}\b(?:about (?:my|our) work|said|testimonial|review|results?)\b"#,
            r#"\b(?:dm|message|chat|contact|hubungi)\s+(?:me|us)\s+if\s+(?:you'?re|you are|interested)\b"#,
            r#"\b(?:i'?ve|i have|we'?ve|we have)\s+(?:got|had)\b[^.!?\n]{0,20}\b\d+\s+(?:businesses|companies|clients|stores|shops|leads)\b"#,
            r#"\blooking to (?:take|grow|scale|boost) your (?:business|brand|store|shop)\b"#,
            r#"\b(?:is|are)\s+here\s+to\s+(?:help|turn|take|build|grow)\b"#,
            r#"\b(?:whatsapp|wa|hubungi|contact)\b[^.!?\n]{0,15}\+?\d[\d\s()-]{7,}\b"#,
        ])
    });
    &SET
}

fn volunteer_cause_guard_patterns() -> &'static RegexSet {
    static SET: LazyLock<RegexSet> = LazyLock::new(|| {
        compile_set(&[
            r#"\b(?:looking for|need|needs|seeking|butuh|cari|mencari|minta)\s+(?:a\s+|an\s+|some\s+|seorang\s+|beberapa\s+)?(?:volunteer|volunteers|relawan|sukarelawan)\b"#,
            r#"\b(?:volunteer|volunteers|relawan|sukarelawan)\s+(?:developer|designer|web developer|web designer|programmer|engineer|team|help|website builder)\b"#,
            r#"\b(?:unpaid|pro\s+bono)\s+(?:developer|designer|web|website|work|role|project)\b"#,
        ])
    });
    &SET
}

fn non_buyer_discussion_guard_patterns() -> &'static RegexSet {
    static SET: LazyLock<RegexSet> = LazyLock::new(|| {
        compile_set(&[
            r#"^(?:diskusi|menurut|pendapat|opini|hot take|bahas|membahas)\b"#,
            r#"\bdid you (?:check|update|review|audit|test|lock|know)\b[^?]{0,100}\?"#,
            r#"\bwhat happens (?:if|when)\b[^?]{0,120}\?"#,
            r#"\bsupport (?:local|small)(?: and (?:local|small))? (?:businesses?|shops?)\b"#,
            r#"\bpost a link to your (?:online )?(?:store|shop|website)\b"#,
            r#"\bcheck out the thread\b"#,
            r#"^\s*you need\s*:"#,
            r#"\b\d+%\s+of\s+(?:devs?|developers?|founders?|people|business(?:es)?)\b"#,
            r#"\bbuild\s*(?:→|->|>)\s*launch\s*(?:→|->|>)\s*sell\b"#,
            r#"\bsebelum\s+(?:bikin|buat|membuat|membangun)\s+(?:website|web|landing page|aplikasi)\b[^.!?]{0,60}\b(?:coba|pikirkan|jawab|tanyakan|tentukan|susun)\b"#,
            r#"\bcoba jawab\b"#,
            r#"\bbelum tahu mulai dari mana\b"#,
            r#"\bcobain\b"#,
            r#"\btry (?:this|it) out\b"#,
            r#"\bminta ai kalian\b"#,
            r#"\b(?:gue|aku|saya)\s+modif\b"#,
            r#"\b(?:biasanya|normalnya|dulu)\b[^.!?]{0,60}\b(?:butuh|perlu)\b[^.!?]{0,40}\b(?:sekarang|kini)\b[^.!?]{0,30}\b(?:cuman|hanya|cuma|menit)\b"#,
            r#"\b(?:tips|cara|panduan|tutorial|belajar)\s+(?:bikin|buat|membuat|membangun|memilih|pakai|menggunakan|setting)\b[^.!?\n]{0,50}\b(?:website|web|landing page|aplikasi|sistem|inventory|inventaris|stok|stock|kasir|pos|erp|crm|barcode|excel|google sheets?|shopify|wordpress)\b"#,
            r#"^\s*is there (?:a|an) (?:website|web ?app|app|platform|tool|service)\b[^?]{0,100}\b(?:where|that|which)\b"#,
            r#"\bwhy (?:do|don'?t) you (?:not )?(?:have|need)\b[^?]{0,100}\b(?:website|web ?site|web ?app|landing page|online store|e-?commerce)\b"#,
            r#"\bwhich one (?:will|would|do|did) you (?:pick|choose|prefer)\b"#,
            r#"\btipi\s+tipi\s+tap\b"#,
            r#"\bgratis(?:an)?\b"#,
            r#"\b(?:cari|nyari|minta)\b[^.!?\n]{0,30}\b(?:gratis|gratisan)\b"#,
            r#"\blooking for\s+(?:a\s+|an\s+)?(?:logo|graphic|brand|ui\/ux|thumbnail)\s+designers?\b"#,
            r#"^\s*mau jadi\b"#,
            r#"\bbuild the new (?:site|website) beside the old\b"#,
            r#"\b(?:i|we)\s+(?:just\s+)?(?:vibecoded|built|made|launched|shipped|created)\b[^.!?\n]{0,80}\b(?:web ?apps?|websites?|web ?sites?|apps?|sites?)\b"#,
            r#"\b(?:aku|gue|saya)\?\s+(?:bikin|buat)\b"#,
            r#"\b(?:bikin|buat|membuat)\s+(?:web|website|aplikasi|web ?app)\b[^.!?\n]{0,80}\b(?:pake|pakai|dengan)\s+(?:ai|chatgpt|claude|kotlin|flutter|react|next\.?js|laravel)\b"#,
            r#"\b(?:gue|aku|saya)\s+(?:minta\s+)?(?:dibikinin|dibuatkan|bikinin|buatin)\b[^.!?\n]{0,120}\b(?:jadinya|hasilnya|sekarang|udah|sudah)\b"#,
            r#"\b(?:jadinya|hasilnya|hasil akhirnya)\s+(?:begin[il]|kaya\s+gini|kayak\s+gini|seperti\s+ini|gini)\b"#,
            r#"\b(?:sekarang|kini)\s+(?:udah|sudah)\s+(?:online|live|launching|tayang|terpublish)\s+(?:di|at)\b"#,
            r#"\b(?:baru\s+)?(?:nyadar|sadar)\b[^.!?\n]{0,40}\b(?:claude|chatgpt|gemini|ai|cursor|lovable|v0|bolt)\b[^.!?\n]{0,60}\b(?:bisa|bikin|buat|membuat)\b"#,
            r#"\bwe could use your help\b"#,
            r#"\b(?:public record|tracker)\b[^.!?\n]{0,100}\b(?:immigration|federal agents?|justice|trump|police|shot|killed)\b"#,
            r#"\b(?:gimana|bagaimana)\s+caranya\b[^.!?\n]{0,100}\b(?:jadi|menjadi|deploy|hosting|publish|online|url|domain|akses|website)\b"#,
            r#"\bhow\s+(?:do i|to|can i)\b[^.!?\n]{0,80}\b(?:turn|convert|make|publish|deploy|host|put)\b[^.!?\n]{0,80}\b(?:url|website|web|online|domain|hosting)\b"#,
            r#"\bmenurut (?:kalian|kamu|anda|lu|gue|kita)\b"#,
            r#"\bhere'?s (?:when|why|how)\b"#,
            r#"\bbefore your .{0,40} renews\b"#,
            r#"\bcheck your invoice\b"#,
            r#"\b(?:makasih|terima kasih)\b[^.!?]{0,50}\b(?:bikin|buat|membuat)\s+(?:website|web|aplikasi)\b"#,
            r#"\b(?:book|booking|daftar|order|pesan|beli|cek)\b[^.!?\n]{0,40}\b(?:lewat|via|di)\s+(?:website|aplikasi|web)\b"#,
            r#"\blooking for (?:creators?|influencers?|ugc|brand ambassadors?|affiliates?)\b"#,
            r#"\b(?:claude|chatgpt|gemini|ai)\b[^.!?\n]{0,80}\b(?:udah bisa|bisa bantu|bisa|can)\b[^.!?\n]{0,40}\b(?:bikin|buat|membuat|create|build)\b[^.!?\n]{0,30}\b(?:online|website|web|app|aplikasi|web ?app)\b"#,
            r#"\b(?:need|needs|have|has)\s+to\s+be\s+online\b"#,
            r#"\b(?:must|should)\s+be\s+online\s+to\s+play\b"#,
            r#"\bonline store for (?:the )?(?:story|single player|game)\b"#,
            r#"^\s*check\s*out\s*(?:my|our)\s*(?:online\s+)?(?:store|shop|website|web ?site|site|shopify)\b"#,
            r#"\bgive me (?:all )?(?:the )?(?:feedback|review|opinions?)\b[^.!?\n]{0,60}\bhttps?:\/\//"#,
            r#"\bdrop your (?:business|side hustle|store|shop|website|link)\b"#,
            r#"\bfollow,\s*connect,\s*and show some love\b"#,
            r#"^\s*if you(?:'re| are)\b[^\n]{0,180}\blet'?s connect\b"#,
        ])
    });
    &SET
}

const BUSINESS_APP_FEATURES: &[(&str, &str, &str, &str)] = &[
    (
        "stock-io",
        "stok masuk/keluar",
        "stock in/out",
        r#"\b(?:stok|stock|barang)\s*(?:masuk|keluar|in|out)(?:\s*(?:dan|and|sampai|-|\/)\s*(?:keluar|masuk|out|in))?\b|\b(?:stock\s*in\s*\/?\s*out|stok\s*in\s*out|stok\s*masuk\s*keluar|barang\s*masuk\s*keluar|mutasi\s*stok|stock\s*movements?)\b"#,
    ),
    (
        "realtime-stock",
        "stok real-time",
        "real-time stock",
        r#"\b(?:(?:stok|stock|inventory|inventaris|persediaan)\s*(?:real[-\s]?time|realtime|langsung|live|terkini)|real[-\s]?time\s*(?:stok|stock|inventory|inventaris|persediaan))\b"#,
    ),
    (
        "sku",
        "SKU",
        "SKU",
        r#"\b(?:sku|kode\s*(?:barang|produk|item|stok)|item\s*code|product\s*code)\b"#,
    ),
    (
        "barcode",
        "scan barcode",
        "barcode scan",
        r#"\b(?:scan(?:ning)?\s*(?:barcode|qr(?:\s*code)?|kode)|barcode(?:\s*scan(?:ner)?)?|pemindai\s*barcode|qr\s*code|scanner\s*barcode|scan\s*qr)\b"#,
    ),
    (
        "batch-po",
        "batch PO",
        "batch PO",
        r#"\b(?:batch\s*po|purchase\s*orders?|po\s*(?:batch|massal|sekaligus|otomatis|rutin)|pesanan\s*pembelian|order\s*pembelian|surat\s*pesanan|restock\s*(?:otomatis|batch)?|re-?order|auto\s*po)\b"#,
    ),
    (
        "multi-user",
        "multi-user",
        "multi-user",
        r#"\b(?:multi[-\s]?users?|multi\s*pengguna|banyak\s*(?:user|pengguna|akun)|beberapa\s*(?:user|pengguna|akun)|hak\s*akses|user\s*roles?|multi\s*akun|akun\s*(?:staff|karyawan|admin|kasir)|admin\s*(?:&|dan|and)\s*kasir)\b"#,
    ),
    (
        "multi-price",
        "multi-harga",
        "multi-price",
        r#"\b(?:multi[-\s]?prices?|multi[-\s]?harga|banyak\s*harga|harga\s*(?:grosir|bertingkat|reseller|member|khusus|cabang)|tier(?:ed)?\s*pric(?:e|es|ing)|price\s*lists?|daftar\s*harga)\b"#,
    ),
    (
        "multi-branch",
        "multi-cabang/gudang",
        "multi-branch/warehouse",
        r#"\b(?:multi[-\s]?(?:cabang|outlet|toko|store|gudang|warehouse)|banyak\s*(?:cabang|gudang|outlet|toko)|beberapa\s*(?:cabang|gudang)|multi\s*lokasi|cabang|gudang|warehouse|lokasi\s*usaha)\b"#,
    ),
    (
        "stock-opname",
        "stock opname",
        "stock opname",
        r#"\b(?:stock\s*opname|stok\s*opname|opname\s*(?:stok|stock|barang)|audit\s*(?:stok|stock|inventaris)|stock\s*take|penyesuaian\s*stok)\b"#,
    ),
    (
        "reports",
        "laporan & rekap",
        "reports & recap",
        r#"\b(?:laporan(?:\s*(?:stok|stock|penjualan|keuangan|inventory))?|reports?|rekap(?:an)?|export\s*(?:ke\s*)?excel|ekspor\s*data)\b"#,
    ),
    (
        "pos",
        "kasir/POS",
        "POS/cashier",
        r#"\b(?:kasir|point\s*of\s*sale|pos|mesin\s*kasir|aplikasi\s*kasir)\b"#,
    ),
    (
        "supplier",
        "data supplier",
        "supplier data",
        r#"\b(?:suppliers?|pemasok|vendor|distributor)\b"#,
    ),
    (
        "expiry",
        "batch & tanggal kadaluarsa",
        "batch & expiry dates",
        r#"\b(?:expir(?:ed|y|ation)|kadaluarsa|kedaluwarsa|tanggal\s*(?:produksi|expired|kadaluarsa)|nomor\s*(?:batch|lot)|lot\s*barang)\b"#,
    ),
    (
        "notifications",
        "notifikasi otomatis",
        "automated notifications",
        r#"\b(?:notifikasi|notifications?|alert|peringatan|stok\s*menipis|low[-\s]?stock|stok\s*minimum|minimum\s*stok|reorder\s*point)\b"#,
    ),
    (
        "invoicing",
        "cetak invoice/struk",
        "invoice/receipt printing",
        r#"\b(?:invoice|faktur|struk|receipts?|nota|surat\s*jalan|delivery\s*orders?|cetak\s*(?:invoice|struk|faktur|nota))\b"#,
    ),
    (
        "customer",
        "data pelanggan/member",
        "customer/member data",
        r#"\b(?:pelanggan|customers?|member|membership|loyalty|poin\s*(?:member|pelanggan)?)\b"#,
    ),
    (
        "catalog",
        "katalog produk",
        "product catalog",
        r#"\b(?:katalog(?:nya)?(?:\s*produk)?|product\s*catalog|kategori\s*produk|varian\s*produk|catalog)\b"#,
    ),
    (
        "payment",
        "pembayaran/QRIS",
        "payment/QRIS",
        r#"\b(?:pembayaran|payments?|qris|transfer|cod|e-?wallet|midtrans|xendit|cicilan)\b"#,
    ),
    (
        "accounting",
        "pembukuan/laba-rugi",
        "bookkeeping/profit-loss",
        r#"\b(?:akuntansi|accounting|pembukuan|laba[-\s]?rugi|profit\s*&?\s*loss|cash\s*flow|arus\s*kas|buku\s*kas|jurnal)\b"#,
    ),
    (
        "automation",
        "otomatisasi alur kerja",
        "workflow automation",
        r#"\b(?:otomatisasi|automation)\b"#,
    ),
];

fn business_app_feature_regexes() -> &'static RegexSet {
    static SET: LazyLock<RegexSet> = LazyLock::new(|| {
        let sources: Vec<String> = BUSINESS_APP_FEATURES
            .iter()
            .map(|(_, _, _, source)| format!("(?i){source}"))
            .collect();
        RegexSet::new(sources)
            .unwrap_or_else(|error| panic!("invalid business app feature regex set ({error})"))
    });
    &SET
}

pub fn normalize_text(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut pending_space = false;
    let flush_space = |out: &mut String, pending_space: &mut bool| {
        if *pending_space && !out.is_empty() {
            out.push(' ');
        }
        *pending_space = false;
    };
    for ch in content.chars() {
        if ch.is_whitespace() {
            pending_space = !out.is_empty();
            continue;
        }
        match ch {
            '\u{2018}' | '\u{2019}' => {
                flush_space(&mut out, &mut pending_space);
                out.push('\'');
            }
            '\u{201C}' | '\u{201D}' => {
                flush_space(&mut out, &mut pending_space);
                out.push('"');
            }
            '\u{2014}' | '\u{2013}' => {
                flush_space(&mut out, &mut pending_space);
                if !out.is_empty() && !out.ends_with(' ') {
                    out.push(' ');
                }
                out.push('-');
                pending_space = true;
            }
            _ => {
                flush_space(&mut out, &mut pending_space);
                out.push(ch);
            }
        }
    }
    out
}

fn inventory_signal_count(text: &str) -> usize {
    let mut seen = std::collections::HashSet::new();
    for matched in inventory_feature_signal().find_iter(text) {
        seen.insert(matched.as_str().to_lowercase());
    }
    seen.len()
}

fn match_count(text: &str, re: &Regex) -> usize {
    re.find_iter(text).count()
}

fn clamp(value: f64) -> i64 {
    value.round().clamp(0.0, 100.0) as i64
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NonBuyerGuard {
    pub kind: &'static str,
    pub classification: &'static str,
    pub reason: &'static str,
    pub explanation: &'static str,
}

fn job_seeker_matches(text: &str) -> bool {
    for captures in job_seeker_base().captures_iter(text) {
        let whole = captures.get(0).unwrap();
        let seek = captures.name("seek1").or_else(|| captures.name("seek2"));
        if seek.is_some() {
            let rest = &text[whole.end()..];
            if job_seeker_sama_suffix().is_match(rest) {
                continue;
            }
        }
        return true;
    }
    false
}

fn has_job_seeker(text: &str) -> bool {
    job_seeker_matches(text)
}

fn has_first_person_buyer_need(text: &str) -> bool {
    for captures in first_person_buyer_need().captures_iter(text) {
        let whole = captures.get(0).unwrap();
        if whole.start() > 0 {
            let previous = text[..whole.start()].chars().next_back();
            if matches!(previous, Some('"') | Some('\'')) {
                continue;
            }
        }
        let verb = captures.name("verb").unwrap();
        let rest = &text[verb.end()..];
        if first_person_negative_follow().is_match(rest) {
            continue;
        }
        return true;
    }
    false
}

pub fn detect_non_buyer_guard(content: &str) -> Option<NonBuyerGuard> {
    let text = normalize_text(content);
    cached_guard(&text)
}

fn detect_non_buyer_guard_normalized(text: &str) -> Option<NonBuyerGuard> {
    if text.is_empty() {
        return None;
    }
    let strong_offering = strong_offering_override().is_match(text);
    let first_person = has_first_person_buyer_need(text) && !strong_offering;
    let asking_for_provider = asking_for_provider().is_match(text);

    if volunteer_cause_guard_patterns().is_match(text) {
        return Some(NonBuyerGuard {
            kind: "discussion",
            classification: "Not Relevant",
            reason: "asks for volunteers or unpaid help rather than a paid buyer request",
            explanation: "Not a buyer lead: the author is looking for volunteers or unpaid help instead of hiring or buying a service.",
        });
    }

    if has_job_seeker(&text) && !first_person {
        return Some(NonBuyerGuard {
            kind: "offering_service",
            classification: "Not Relevant",
            reason: "is looking for work rather than buying a service",
            explanation: "Not a buyer lead: the author is offering their own availability instead of requesting a service for their business.",
        });
    }

    if job_posting().is_match(&text) {
        return Some(NonBuyerGuard {
            kind: "hiring",
            classification: "Not Relevant",
            reason: "is a job opening or recruitment post, not a buyer request",
            explanation: "Not a buyer lead: the author is recruiting for a role instead of asking to buy a service.",
        });
    }

    let matches_seller = strong_offering
        || seller_offering_guard_patterns().is_match(text)
        || (jasa_offering().is_match(text) && !buyer_inquiry_cue().is_match(text))
        || (!asking_for_provider
            && (seller_indonesia_help().is_match(text) || open_for_work_alt().is_match(text)));
    if matches_seller {
        return Some(NonBuyerGuard {
            kind: "offering_service",
            classification: "Not Relevant",
            reason: "promotes or offers the author's own service instead of asking to buy",
            explanation: "Not a buyer lead: the author is offering or promoting a service, not requesting one for their own project.",
        });
    }

    let matches_discussion = non_buyer_discussion_guard_patterns().is_match(text);
    let explicit_non_buyer_signal = gratis().is_match(&text);
    if matches_discussion && (!first_person || explicit_non_buyer_signal) {
        return Some(NonBuyerGuard {
            kind: "discussion",
            classification: "General Business Discussion",
            reason: "reads as advice, promotion, or discussion rather than a buying request",
            explanation: "Not a buyer lead: the post shares advice, promotion, or general discussion instead of asking to buy a service.",
        });
    }
    None
}

pub fn apply_content_aware_guards(analysis: AiAnalysis, content: &str) -> AiAnalysis {
    let Some(guard) = detect_non_buyer_guard(content) else {
        return analysis;
    };
    apply_non_buyer_guard(analysis, guard)
}

fn apply_non_buyer_guard(mut analysis: AiAnalysis, guard: NonBuyerGuard) -> AiAnalysis {
    if !analysis.is_relevant
        && (analysis.classification == "Not Relevant" || analysis.post_intent == guard.kind)
    {
        return analysis;
    }
    let intent_score = analysis.intent_score.min(20).clamp(0, 100);
    let relevance_score = analysis.relevance_score.min(15).clamp(0, 100);
    let specificity_score = analysis.specificity_score.min(25).clamp(0, 100);
    let opportunity_score = analysis.opportunity_score.min(15).clamp(0, 100);
    let weighted = compute_lead_score(
        intent_score,
        relevance_score,
        specificity_score,
        opportunity_score,
    );
    analysis.is_relevant = false;
    analysis.classification = guard.classification.to_string();
    analysis.post_intent = guard.kind.to_string();
    analysis.business_context = None;
    analysis.requirements = Vec::new();
    analysis.intent_score = intent_score;
    analysis.relevance_score = relevance_score;
    analysis.specificity_score = specificity_score;
    analysis.opportunity_score = opportunity_score;
    analysis.score = weighted.min(49);
    analysis.priority = "Low".to_string();
    let combined = format!("{} {}", guard.explanation, analysis.explanation);
    analysis.explanation = combined.chars().take(600).collect();
    analysis.suggested_reply = None;
    analysis
}

struct CategoryMatch {
    category: &'static str,
    matched: Vec<String>,
    hesitant: bool,
}

fn detect_category(text: &str) -> CategoryMatch {
    let hesitant = hesitation().is_match(text);
    let discourse = discourse().is_match(text);

    if negative_need().is_match(text) {
        return CategoryMatch {
            category: "Not Relevant",
            matched: vec!["explicitly says a website is not needed".to_string()],
            hesitant,
        };
    }

    if let Some(redesign_match) = redesign().find(text) {
        if !discourse
            && website_term().is_match(text)
            && !negative_dev_activity().is_match(text)
        {
            return CategoryMatch {
                category: "Website Redesign Needed",
                matched: vec![
                    format!(
                        "mentions \"{}\"",
                        redesign_match.as_str().to_lowercase()
                    ),
                    "references an existing website".to_string(),
                ],
                hesitant,
            };
        }
    }

    let ecommerce_match = if !discourse {
        ecommerce().find(text)
    } else {
        None
    };
    if let Some(ecommerce_match) = ecommerce_match {
        let need_or_move = strong_need().is_match(text) || ecommerce_need_or_move().is_match(text);
        if !negative_dev_activity().is_match(text) && need_or_move {
            return CategoryMatch {
                category: "E-commerce Website Needed",
                matched: vec![format!(
                    "mentions \"{}\"",
                    ecommerce_match.as_str().to_lowercase()
                )],
                hesitant,
            };
        }
    }

    let build_request = strong_need().is_match(text)
        || (!how_to_cue().is_match(text)
            && (custom_build_request().is_match(text) || build_request_signal().is_match(text)));
    let inventory_app = !discourse
        && !negative_dev_activity().is_match(text)
        && (inventory_app().is_match(text) || inventory_signal_count(text) >= 3)
        && build_request;
    if inventory_app {
        return CategoryMatch {
            category: "Web Application Needed",
            matched: vec!["describes a custom inventory or business app need".to_string()],
            hesitant,
        };
    }

    let web_app_match = if !discourse {
        web_app().find(text)
    } else {
        None
    };
    if let Some(web_app_match) = web_app_match {
        if !negative_dev_activity().is_match(text) && build_request {
            return CategoryMatch {
                category: "Web Application Needed",
                matched: vec![format!(
                    "mentions \"{}\"",
                    web_app_match.as_str().to_lowercase()
                )],
                hesitant,
            };
        }
    }

    if !discourse && developer_need().is_match(text) && !negative_dev_activity().is_match(text) {
        return CategoryMatch {
            category: "Looking for Web Developer",
            matched: vec!["asks for or is hiring a developer".to_string()],
            hesitant,
        };
    }

    let website_need = !discourse
        && (need_then_website().is_match(text) || website_then_need().is_match(text));
    if website_need && !negative_dev_activity().is_match(text) {
        return CategoryMatch {
            category: "Website Development Needed",
            matched: vec!["states a need for a website or landing page".to_string()],
            hesitant,
        };
    }

    if business_terms().is_match(text) {
        return CategoryMatch {
            category: "General Business Discussion",
            matched: vec!["business or web discussion without a direct request".to_string()],
            hesitant,
        };
    }

    CategoryMatch {
        category: "Not Relevant",
        matched: vec!["no website development need detected".to_string()],
        hesitant,
    }
}

fn extract_requirements(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for matched in concrete_detail().find_iter(text) {
        let value = matched
            .as_str()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let key = value.to_lowercase();
        if value.is_empty() || !seen.insert(key) {
            continue;
        }
        if value.chars().count() > 120 {
            let prefix: String = value.chars().take(117).collect();
            result.push(format!("{}...", prefix.trim_end()));
        } else {
            result.push(value);
        }
        if result.len() >= 8 {
            break;
        }
    }
    result
}

fn intent_label_for(category: &str, text: &str) -> String {
    if category == "Website Development Needed" && landing_page_term().is_match(text) {
        return "Needs a new landing page built".to_string();
    }
    if category == "Web Application Needed"
        && (inventory_app().is_match(text) || inventory_signal_count(text) >= 3)
    {
        return "Needs a custom inventory or business app built".to_string();
    }
    match category {
        "Website Development Needed" => "Needs a new website built",
        "Website Redesign Needed" => "Wants to redesign or revamp an existing website",
        "E-commerce Website Needed" => "Needs an e-commerce website or online store",
        "Web Application Needed" => "Needs a custom web application built",
        "Looking for Web Developer" => "Looking to hire a web developer or freelancer",
        "General Business Discussion" => {
            "General business or website discussion without a direct buying request"
        }
        _ => "No website development opportunity detected",
    }
    .to_string()
}

fn detect_post_intent(text: &str, category: &str) -> &'static str {
    if offering_service().is_match(text) {
        return "offering_service";
    }
    if job_posting().is_match(text) {
        return "hiring";
    }
    if category != "Not Relevant" && category != "General Business Discussion" {
        return "needs_service";
    }
    if !discourse().is_match(text) {
        if needs_service().is_match(text) {
            return "needs_service";
        }
        if jasa_term().is_match(text) {
            return "offering_service";
        }
    }
    if category == "General Business Discussion" {
        return "discussion";
    }
    "other"
}

fn detect_topics(text: &str) -> Vec<String> {
    let mut topics: Vec<String> = Vec::new();
    if website_term().is_match(text) || need_then_website().is_match(text) {
        topics.push("website".to_string());
    }
    if ecommerce().is_match(text) {
        topics.push("ecommerce".to_string());
    }
    if web_app().is_match(text) {
        topics.push("web app".to_string());
    }
    if inventory_app().is_match(text) || inventory_signal_count(text) >= 3 {
        topics.push("inventory management".to_string());
        topics.push("web app".to_string());
    }
    if developer_term().is_match(text) || developer_need().is_match(text) {
        topics.push("web developer".to_string());
    }
    if job_posting().is_match(text) {
        topics.push("job opening".to_string());
    }
    if logo_design_term().is_match(text) {
        topics.push("logo design".to_string());
    }
    if graphic_design_term().is_match(text) {
        topics.push("graphic design".to_string());
    }
    if digital_marketing_term().is_match(text) {
        topics.push("digital marketing".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::new();
    for topic in topics {
        if seen.insert(topic.clone()) {
            unique.push(topic);
        }
    }
    unique.truncate(6);
    unique
}

// ---------------------------------------------------------------------------
// Reply generation
// ---------------------------------------------------------------------------

pub fn reply_language_for_post(content: &str) -> &'static str {
    match detect_post_language(content) {
        "id" => "id",
        "en" => "en",
        _ => {
            if indonesian_fallback_cue().is_match(content) {
                "id"
            } else {
                "en"
            }
        }
    }
}

fn looks_indonesian(text: &str) -> bool {
    reply_language_for_post(text) == "id"
}

fn detect_business_app_features(text: &str) -> Vec<(&'static str, &'static str, &'static str)> {
    let regexes = business_app_feature_regexes();
    let mut matched_indices: Vec<usize> = regexes.matches(text).iter().collect();
    matched_indices.sort_unstable();
    let mut matched: Vec<(&'static str, &'static str, &'static str)> =
        Vec::with_capacity(matched_indices.len());
    for index in matched_indices {
        let (key, id_label, en_label, _) = BUSINESS_APP_FEATURES[index];
        matched.push((key, id_label, en_label));
    }
    if inventory_app().is_match(text) || inventory_signal_count(text) >= 2 {
        const PRIORITY_ORDER: [&str; 20] = [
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
        matched.sort_by_key(|(key, _, _)| {
            PRIORITY_ORDER
                .iter()
                .position(|item| item == key)
                .unwrap_or(usize::MAX)
        });
    }
    matched
}

fn app_product_label(text: &str, indonesian: bool, category: &str) -> String {
    let explicit_inventory_app = explicit_inventory_app().is_match(text);
    let has_stock_words = has_stock_words().is_match(text);
    let has_ecommerce = category == "E-commerce Website Needed" || ecommerce().is_match(text);
    if has_ecommerce && !explicit_inventory_app {
        return if indonesian {
            "website toko online custom".to_string()
        } else {
            "custom online store".to_string()
        };
    }
    if explicit_inventory_app {
        return if indonesian {
            "aplikasi inventory custom".to_string()
        } else {
            "custom inventory app".to_string()
        };
    }
    if pos_business().is_match(text) {
        if indonesian {
            return if f_and_b_business().is_match(text) {
                "aplikasi POS khusus F&B".to_string()
            } else {
                "aplikasi kasir/POS custom".to_string()
            };
        }
        return if f_and_b_business().is_match(text) {
            "F&B POS app".to_string()
        } else {
            "custom POS app".to_string()
        };
    }
    if inventory_app().is_match(text) && has_stock_words {
        return if indonesian {
            "aplikasi inventory custom".to_string()
        } else {
            "custom inventory app".to_string()
        };
    }
    if booking_terms().is_match(text) {
        return if indonesian {
            "sistem booking custom".to_string()
        } else {
            "custom booking system".to_string()
        };
    }
    if has_ecommerce {
        return if indonesian {
            "website toko online custom".to_string()
        } else {
            "custom online store".to_string()
        };
    }
    if crm_customer().is_match(text) {
        return if indonesian {
            "aplikasi CRM/member custom".to_string()
        } else {
            "custom CRM app".to_string()
        };
    }
    if indonesian {
        "aplikasi web custom".to_string()
    } else {
        "custom web app".to_string()
    }
}

fn build_custom_business_app_reply(content: &str, category: &str, handle: &str) -> Option<String> {
    let is_app_category =
        category == "Web Application Needed" || category == "E-commerce Website Needed";
    let is_inventory_post = inventory_app().is_match(content) || inventory_signal_count(content) >= 3;
    if !is_app_category && !is_inventory_post {
        return None;
    }
    let features = detect_business_app_features(content);
    let indonesian = looks_indonesian(content);
    let product = app_product_label(content, indonesian, category);
    let is_pos_product = pos_business().is_match(content) && pos_word().is_match(&product);
    let has_qris = qris_payment().is_match(content);
    let has_cash = cash_payment().is_match(content);
    let separate_qris_cash = features.iter().any(|(key, _, _)| *key == "payment")
        && has_qris
        && has_cash;
    let external_integration = external_payment_integration().is_match(content);
    let mut excluded = std::collections::HashSet::new();
    if separate_qris_cash {
        excluded.insert("payment");
    }
    if is_pos_product {
        excluded.insert("pos");
    }
    let remaining_features: Vec<String> = features
        .iter()
        .filter(|(key, _, _)| !excluded.contains(key))
        .map(|(_, id_label, en_label)| {
            if indonesian {
                (*id_label).to_string()
            } else {
                (*en_label).to_string()
            }
        })
        .collect();
    let greeting = if indonesian {
        if handle.is_empty() {
            "Halo kak!".to_string()
        } else {
            format!("Halo kak @{handle}!")
        }
    } else if handle.is_empty() {
        "Hi there!".to_string()
    } else {
        format!("Hi @{handle}!")
    };
    let payment_clause = if separate_qris_cash {
        if indonesian {
            " dengan metode pembayaran terpisah antara QRIS dan cash"
        } else {
            " with separate QRIS and cash payment tracking"
        }
    } else {
        ""
    };
    let integration_sentence = if external_integration {
        Some(if indonesian {
            "Untuk QRIS eksternal juga bisa kita diskusikan integrasinya, jadi transaksi tetap tercatat otomatis di sistem."
        } else {
            "For external QRIS, we can also discuss the integration so transactions are still recorded automatically in the system."
        })
    } else {
        None
    };
    let demo_offer = if indonesian {
        "Saya bisa bantu buatkan free demo dulu sesuai kebutuhan bisnis kakak. Kalau tertarik, boleh DM ya kak, kita ngobrol santai dulu 😊"
    } else {
        "I can put together a free demo first based on your business needs. If you're interested, feel free to DM me so we can chat casually 😊"
    };
    let article = if !indonesian
        && (product.starts_with(|c: char| matches!(c.to_ascii_lowercase(), 'a' | 'e' | 'i' | 'o' | 'u'))
            || product.to_lowercase().starts_with("f&b"))
    {
        "an"
    } else {
        "a"
    };

    let build = |feature_count: usize, include_integration: bool| -> String {
        let feature_list = remaining_features
            .iter()
            .take(feature_count)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        let feature_clause = if feature_list.is_empty() {
            String::new()
        } else if indonesian {
            if separate_qris_cash {
                format!(", serta fitur {feature_list}")
            } else {
                format!(" dengan fitur {feature_list}")
            }
        } else if separate_qris_cash {
            format!(", plus {feature_list}")
        } else {
            format!(" with {feature_list}")
        };
        let lead = if indonesian {
            format!(
                "{greeting} Kebetulan saya bisa bantu develop {product}{payment_clause}{feature_clause}."
            )
        } else {
            format!(
                "{greeting} I can help develop {article} {product}{payment_clause}{feature_clause}."
            )
        };
        let first_paragraph = match integration_sentence {
            Some(sentence) if include_integration => format!("{lead} {sentence}"),
            _ => lead,
        };
        format!("{first_paragraph}\n{demo_offer}\nPortfolio: {PORTFOLIO_URL}")
    };

    for count in (0..=remaining_features.len()).rev() {
        let candidate = build(count, external_integration);
        if candidate.chars().count() <= REPLY_MAX_CHARS {
            return Some(ensure_portfolio_link(&candidate, REPLY_MAX_CHARS));
        }
    }
    for count in (0..=remaining_features.len()).rev() {
        let candidate = build(count, false);
        if candidate.chars().count() <= REPLY_MAX_CHARS {
            return Some(ensure_portfolio_link(&candidate, REPLY_MAX_CHARS));
        }
    }
    Some(ensure_portfolio_link(&build(0, false), REPLY_MAX_CHARS))
}

pub fn generate_heuristic_reply(category: &str, content: &str, author: Option<&str>) -> String {
    let handle: String = author
        .unwrap_or("")
        .trim_start_matches('@')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'))
        .take(30)
        .collect();
    if let Some(custom) = build_custom_business_app_reply(content, category, &handle) {
        return custom;
    }
    let indonesian = looks_indonesian(content);
    let greeting = if indonesian {
        if handle.is_empty() {
            "Halo kak!".to_string()
        } else {
            format!("Halo kak @{handle}!")
        }
    } else if handle.is_empty() {
        "Hi!".to_string()
    } else {
        format!("Hi @{handle}!")
    };
    let body = if indonesian {
        match category {
            "Website Development Needed" => {
                "Kebetulan saya bisa bantu develop website yang sesuai kebutuhan bisnis kakak."
            }
            "Website Redesign Needed" => {
                "Kebetulan saya bisa bantu redesign website kakak supaya tampilannya lebih rapi dan mudah diupdate."
            }
            "E-commerce Website Needed" => {
                "Kebetulan saya bisa bantu develop website toko online yang sesuai kebutuhan bisnis kakak."
            }
            "Web Application Needed" => {
                "Kebetulan saya bisa bantu develop aplikasi web custom sesuai alur bisnis kakak."
            }
            "Looking for Web Developer" => {
                "Kebetulan saya bisa bantu develop website atau aplikasi web sesuai kebutuhan proyek kakak."
            }
            _ => "Kebetulan saya bisa bantu develop website atau aplikasi web sesuai kebutuhan kakak.",
        }
    } else {
        match category {
            "Website Development Needed" => {
                "I can help develop a website that fits your business needs, from the design to the features you need."
            }
            "Website Redesign Needed" => {
                "I can help redesign your website so it looks cleaner and is easier to update."
            }
            "E-commerce Website Needed" => {
                "I can help develop an online store that fits your business needs."
            }
            "Web Application Needed" => {
                "I can help develop a custom web app that fits your business workflow."
            }
            "Looking for Web Developer" => {
                "I can help develop your website or web app based on what your project needs."
            }
            _ => "I can help develop a website or web app that fits your needs.",
        }
    };
    let demo_offer = if indonesian {
        "Saya bisa bantu buatkan free demo dulu sesuai kebutuhan bisnis kakak. Kalau tertarik, boleh DM ya kak, kita ngobrol santai dulu 😊"
    } else {
        "I can put together a free demo first based on your business needs. If you're interested, feel free to DM me so we can chat casually 😊"
    };
    let full = format!("{greeting} {body}\n{demo_offer}\nPortfolio: {PORTFOLIO_URL}");
    ensure_portfolio_link(&full, REPLY_MAX_CHARS)
}

// ---------------------------------------------------------------------------
// Public analysis entry points
// ---------------------------------------------------------------------------

pub fn analyze_heuristic(content: &str, author: Option<&str>) -> AiAnalysis {
    let mut analysis = cached_base_analysis(content);
    if analysis.is_relevant && analysis.suggested_reply.is_none() {
        analysis.suggested_reply = Some(generate_heuristic_reply(
            &analysis.classification,
            content,
            author,
        ));
    }
    analysis
}

fn analyze_heuristic_normalized(
    content: &str,
    author: Option<&str>,
    text: &str,
    include_reply: bool,
) -> AiAnalysis {
    let detection = detect_category(text);
    let category = detection.category;
    let is_relevant = category != "Not Relevant" && category != "General Business Discussion";

    let mut matched = detection.matched.clone();
    let urgency_count = match_count(&text, urgency());
    let budget_count = match_count(&text, budget());
    let detail_count = match_count(&text, concrete_detail());
    let opportunity_count = match_count(&text, opportunity_cue());
    let has_strong_need = strong_need().is_match(&text);

    if has_strong_need {
        matched.push("uses explicit need or hiring language".to_string());
    }
    if urgency_count > 0 {
        matched.push("mentions timeline or urgency".to_string());
    }
    if budget_count > 0 {
        matched.push("mentions budget or pricing".to_string());
    }
    if detail_count > 0 {
        matched.push("includes concrete project details".to_string());
    }
    if opportunity_count > 0 {
        matched.push("invites recommendations or replies".to_string());
    }

    let (intent_score, relevance_score, specificity_score, opportunity_score) = if !is_relevant {
        let general = category == "General Business Discussion";
        (
            if general { 26.0 } else { 5.0 },
            if general { 38.0 } else { 10.0 },
            if general {
                clamp(22.0 + detail_count as f64 * 4.0) as f64
            } else {
                12.0
            },
            if general { 18.0 } else { 5.0 },
        )
    } else {
        let base_intent = if category == "Looking for Web Developer" {
            66.0
        } else if matches!(
            category,
            "Website Redesign Needed"
                | "E-commerce Website Needed"
                | "Web Application Needed"
                | "Website Development Needed"
        ) {
            72.0
        } else {
            60.0
        };
        let base_relevance = if category == "Looking for Web Developer" {
            78.0
        } else {
            84.0
        };
        (
            base_intent
                + if has_strong_need { 8.0 } else { 0.0 }
                + (urgency_count as f64 * 4.0).min(8.0)
                + (budget_count as f64 * 3.0).min(6.0)
                - if detection.hesitant { 18.0 } else { 0.0 },
            base_relevance
                + if has_strong_need { 4.0 } else { 0.0 }
                + (detail_count as f64 * 3.0).min(6.0)
                - if detection.hesitant { 12.0 } else { 0.0 },
            38.0 + ((text.chars().count() as f64) / 12.0).floor().min(18.0)
                + (detail_count as f64 * 6.0).min(20.0)
                + (budget_count as f64 * 4.0).min(8.0),
            48.0 + (opportunity_count as f64 * 5.0).min(16.0)
                + (urgency_count as f64 * 4.0).min(12.0)
                + (budget_count as f64 * 4.0).min(10.0)
                + if has_strong_need { 6.0 } else { 0.0 }
                - if detection.hesitant { 15.0 } else { 0.0 },
        )
    };

    let intent_score = clamp(intent_score);
    let relevance_score = clamp(relevance_score);
    let specificity_score = clamp(specificity_score);
    let opportunity_score = clamp(opportunity_score);

    let score = compute_lead_score(
        intent_score,
        relevance_score,
        specificity_score,
        opportunity_score,
    );
    let priority = if is_relevant {
        crate::ai::priority_from_score(score).to_string()
    } else {
        "Low".to_string()
    };
    let intent = intent_label_for(category, text);
    let requirements = if is_relevant {
        extract_requirements(text)
    } else {
        Vec::new()
    };
    let business_context = if is_relevant {
        if category == "Looking for Web Developer" {
            Some("The author is looking for help with a web project.".to_string())
        } else if category == "Web Application Needed"
            && (inventory_app().is_match(text) || inventory_signal_count(text) >= 2)
        {
            Some("The author needs a custom inventory or business app built.".to_string())
        } else {
            Some(format!(
                "The author describes a need related to {}.",
                category.to_lowercase()
            ))
        }
    } else {
        None
    };

    if detection.hesitant {
        matched.push("shows hesitation or early-stage interest".to_string());
    }
    if matched.len() == 1 && !is_relevant {
        matched.push("scores stay low across intent and opportunity".to_string());
    }

    let explanation = if is_relevant {
        format!(
            "Analysis: {}. Score {}/100, so priority is {}.",
            matched.join("; "),
            score,
            priority
        )
    } else if category == "General Business Discussion" {
        format!(
            "Analysis: {}. It reads as a general discussion rather than an active buying signal.",
            matched.join("; ")
        )
    } else {
        format!(
            "Analysis: {}. No clear website development need is present.",
            matched.join("; ")
        )
    };

    let analysis = AiAnalysis {
        is_relevant,
        classification: category.to_string(),
        post_intent: detect_post_intent(text, category).to_string(),
        topics: detect_topics(text),
        intent,
        business_context,
        requirements,
        intent_score,
        relevance_score,
        specificity_score,
        opportunity_score,
        score: if is_relevant { score } else { score.min(49) },
        priority,
        explanation,
        suggested_reply: if is_relevant && include_reply {
            Some(generate_heuristic_reply(category, content, author))
        } else {
            None
        },
        goal_match: None,
        goal_match_reason: None,
        goal_text: None,
    };
    match cached_guard(text) {
        Some(guard) => apply_non_buyer_guard(analysis, guard),
        None => analysis,
    }
}

pub fn prefilter_non_relevant(content: &str, author: Option<&str>) -> Option<AiAnalysis> {
    let _ = author;
    if let Some(cached) = PREFILTER_CACHE.with(|cell| cell.borrow().get(content).cloned()) {
        return cached;
    }
    let result = compute_prefilter_non_relevant(content);
    PREFILTER_CACHE.with(|cell| {
        insert_bounded(&mut cell.borrow_mut(), content, result.clone())
    });
    result
}

fn compute_prefilter_non_relevant(content: &str) -> Option<AiAnalysis> {
    let analysis = cached_base_analysis(content);
    if analysis.is_relevant {
        return None;
    }
    let text = normalize_text(content);
    if negative_need().is_match(&text) {
        return Some(analysis);
    }
    if job_posting().is_match(&text) {
        return Some(analysis);
    }
    if offering_service().is_match(&text) {
        return Some(analysis);
    }
    if matches!(
        analysis.post_intent.as_str(),
        "discussion" | "offering_service" | "hiring"
    ) {
        return Some(analysis);
    }
    let inventory_signals = inventory_signal_count(&text);
    let has_signal = business_terms().is_match(&text)
        || website_term().is_match(&text)
        || ecommerce().is_match(&text)
        || web_app().is_match(&text)
        || developer_term().is_match(&text)
        || developer_need().is_match(&text)
        || inventory_app().is_match(&text)
        || inventory_signals >= 2
        || (inventory_signals >= 1 && prefilter_signal_soft().is_match(&text))
        || prefilter_signal_custom().is_match(&text);
    if !has_signal {
        return Some(analysis);
    }
    None
}

pub fn analyze_goal_heuristic(
    content: &str,
    goal: &str,
    target_intents: &[String],
    include_keywords: &[String],
    exclude_keywords: &[String],
) -> AiAnalysis {
    let text = normalize_text(content);
    let lowered = text.to_lowercase();

    let excluded = exclude_keywords
        .iter()
        .find(|kw| !kw.trim().is_empty() && lowered.contains(&kw.trim().to_lowercase()))
        .cloned();

    let mut matched_terms: Vec<String> = Vec::new();
    for kw in include_keywords {
        let needle = kw.trim().to_lowercase();
        if needle.len() >= 2 && lowered.contains(&needle) && !matched_terms.contains(&needle) {
            matched_terms.push(needle);
        }
    }
    if matched_terms.is_empty() {
        for word in goal
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() >= 3)
        {
            if lowered.contains(word) && !matched_terms.contains(&word.to_string()) {
                matched_terms.push(word.to_string());
            }
        }
    }

    let post_intent = if job_posting().is_match(&text) {
        "hiring"
    } else if offering_service().is_match(&text) {
        "offering_service"
    } else if needs_service().is_match(&text) {
        "needs_service"
    } else if discourse().is_match(&text) {
        "discussion"
    } else {
        "other"
    };

    let intent_matches = target_intents.is_empty()
        || target_intents.iter().any(|wanted| wanted == post_intent)
        || (post_intent == "other" && !target_intents.iter().any(|w| w == "hiring"));

    let is_relevant = excluded.is_none() && !matched_terms.is_empty() && intent_matches;
    let intent_score = if is_relevant {
        if target_intents.iter().any(|w| w == post_intent) {
            82
        } else {
            68
        }
    } else {
        25
    };
    let relevance_score = if is_relevant {
        (60 + (matched_terms.len() as i64) * 10).min(92)
    } else {
        20
    };
    let specificity_score = if is_relevant {
        (50 + (matched_terms.len() as i64) * 8).min(85)
    } else {
        25
    };
    let opportunity_score = if is_relevant { 72 } else { 20 };
    let score = compute_lead_score(
        intent_score,
        relevance_score,
        specificity_score,
        opportunity_score,
    );
    let score = if is_relevant { score } else { score.min(49) };
    let priority = if is_relevant {
        crate::ai::priority_from_score(score)
    } else {
        "Low"
    };
    let classification = if is_relevant {
        "Goal Match"
    } else {
        "Not Relevant"
    };
    let explanation = if let Some(ex) = excluded {
        format!("Excluded because the post mentions \"{ex}\".")
    } else if is_relevant {
        format!(
            "Matches goal topic ({}) with detected post intent \"{post_intent}\".",
            matched_terms
                .iter()
                .take(4)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ")
        )
    } else if matched_terms.is_empty() {
        "No matching keywords from the search goal were found in this post.".to_string()
    } else {
        format!("Post intent \"{post_intent}\" does not match the goal's target intent.")
    };

    AiAnalysis {
        is_relevant,
        classification: classification.to_string(),
        post_intent: post_intent.to_string(),
        topics: matched_terms.into_iter().take(6).collect(),
        intent: if is_relevant {
            format!("Matches search goal ({post_intent})")
        } else {
            "Does not match search goal".to_string()
        },
        business_context: None,
        requirements: Vec::new(),
        intent_score,
        relevance_score,
        specificity_score,
        opportunity_score,
        score,
        priority: priority.to_string(),
        explanation,
        suggested_reply: None,
        goal_match: None,
        goal_match_reason: None,
        goal_text: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(analysis: &AiAnalysis) -> String {
        format!("{analysis:?}")
    }

    #[test]
    fn bounded_cache_clears_on_overflow() {
        let mut map = BTreeMap::new();
        for i in 0..(HEURISTIC_CACHE_MAX_ENTRIES + 44) {
            insert_bounded(&mut map, &i.to_string(), i);
        }
        assert!(!map.is_empty());
        assert!(map.len() <= HEURISTIC_CACHE_MAX_ENTRIES);
    }

    #[test]
    fn guard_cache_matches_uncached_result() {
        let content = "Saya butuh jasa pembuatan website untuk toko online saya, budget 5 juta.";
        let normalized = normalize_text(content);
        let expected = detect_non_buyer_guard_normalized(&normalized);
        assert_eq!(detect_non_buyer_guard(content), expected);
        assert_eq!(detect_non_buyer_guard(content), expected);
    }

    #[test]
    fn prefilter_cache_does_not_drop_generated_reply() {
        let content = "I need a website for my business";
        assert!(prefilter_non_relevant(content, Some("@budi")).is_none());
        let first = analyze_heuristic(content, Some("@budi"));
        let second = analyze_heuristic(content, Some("@budi"));
        assert_eq!(snapshot(&first), snapshot(&second));
        assert!(first.is_relevant);
        let reply = first.suggested_reply.expect("relevant analysis has reply");
        assert!(reply.contains("budi"));
    }

    #[test]
    fn prefilter_cache_matches_repeated_calls() {
        let content = "I don't need a website for my business, just asking.";
        let first = prefilter_non_relevant(content, Some("@budi"));
        let second = prefilter_non_relevant(content, Some("@budi"));
        match (first, second) {
            (Some(a), Some(b)) => assert_eq!(snapshot(&a), snapshot(&b)),
            (None, None) => {}
            other => panic!("prefilter cache changed result: {other:?}"),
        }
    }
}
