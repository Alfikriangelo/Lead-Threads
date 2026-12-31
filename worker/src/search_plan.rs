use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::models::SearchResultItem;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPlanCriteria {
    pub intents: Vec<String>,
    pub include_keywords: Vec<String>,
    pub exclude_keywords: Vec<String>,
    pub relevant_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchPlan {
    pub summary: String,
    pub queries: Vec<String>,
    pub criteria: SearchPlanCriteria,
    pub source: String,
}

impl SearchPlan {
    pub fn to_value(&self) -> Value {
        json!({
            "summary": self.summary,
            "queries": self.queries,
            "criteria": {
                "intents": self.criteria.intents,
                "includeKeywords": self.criteria.include_keywords,
                "excludeKeywords": self.criteria.exclude_keywords,
                "relevantOnly": self.criteria.relevant_only,
            },
            "source": self.source,
        })
    }
}

pub fn is_plan_criteria_active(criteria: &SearchPlanCriteria) -> bool {
    !criteria.intents.is_empty()
        || !criteria.include_keywords.is_empty()
        || !criteria.exclude_keywords.is_empty()
        || criteria.relevant_only
}

const WEBSITE_TOPIC_TERMS: &[&str] = &[
    "website", "web site", "situs", "situs web", "situs online", "landing page", "landing",
    "webapp", "web app", "web apps", "aplikasi", "aplikasi web", "aplikasi mobile", "mobile app",
    "android", "ios", "web application", "webpage", "web page", "laman web", "sistem",
    "online store", "toko online", "toko daring", "olshop", "marketplace", "ecommerce",
    "e-commerce", "company profile", "company website", "profil perusahaan", "website perusahaan",
    "web perusahaan", "web profil", "wordpress", "shopify", "desain web", "web design",
    "web development", "pengembangan web", "jasa website", "bikin website", "bikinin website",
    "buat website", "pembuatan website", "platform", "dashboard", "booking", "reservasi",
    "payment gateway", "inventory", "inventaris", "inventori", "stok", "stock", "gudang",
    "warehouse", "sku", "barcode", "purchase order", "stock opname", "multi-harga",
    "multi harga", "multiharga", "multi-price", "multi price", "multiprice", "multi-user",
    "multi user", "multiuser", "multi-cabang", "multi cabang", "multicabang", "multi-gudang",
    "multi gudang", "multigudang", "kasir", "point of sale", "software", "erp", "crm",
    "otomatisasi", "automation", "aplikasi custom", "sistem custom", "aplikasi internal",
    "sistem internal",
];

const INVENTORY_TOPIC_TERMS: &[&str] = &[
    "inventory", "inventaris", "inventarisasi", "inventori", "persediaan", "persediaan barang",
    "stok", "stock", "gudang", "warehouse", "sku", "barcode", "qr code", "qr  code", "qrcode",
    "stock opname", "stok opname", "purchase order", "purchase orders", "batch po",
    "multi-harga", "multi harga", "multiharga", "multi-price", "multi price", "multiprice",
    "multi-user", "multi user", "multiuser", "multi-cabang", "multi cabang", "multicabang",
    "multi-gudang", "multi gudang", "multigudang", "kasir", "point of sale", "erp", "crm",
    "otomatisasi", "automation", "software custom", "aplikasi custom", "sistem custom",
    "aplikasi internal", "sistem internal", "aplikasi kasir", "sistem kasir",
];

const DEVELOPER_TOPIC_TERMS: &[&str] = &[
    "web developer", "developer web", "pengembang web", "pengembang aplikasi",
    "programmer web", "web programmer", "dev web", "developer", "programmer", "pemrogram",
    "frontend", "front-end", "backend", "back-end", "fullstack", "full stack", "full-stack",
    "software engineer", "software developer", "software house", "mobile developer",
    "app developer", "react developer", "nextjs developer", "laravel developer", "agensi web",
    "web agency", "digital agency", "freelancer web", "web freelancer",
];

const JOB_GOAL_TERMS: &[&str] = &[
    "loker", "lowongan", "lowongan kerja", "hiring", "rekrutmen", "recruitment", "vocancy",
    "vacancy", "vacancies", "job opening", "job", "posisi", "dibutuhkan", "we are hiring",
    "we're hiring", "were hiring", "open recruitment", "mencari kandidat", "cari kandidat", "butuh karyawan",
    "butuh freelancer", "membuka lowongan", "buka lowongan", "rekrut", "merekrut", "karier",
    "karir", "looking for freelancer", "need freelancer", "cari freelancer",
];

const OFFERING_GOAL_TERMS: &[&str] = &[
    "jual jasa", "menawarkan jasa", "menyediakan jasa", "offering service", "offer service",
    "offers service", "promosi", "penyedia jasa", "jasa saya", "open for work",
    "open commission", "open for project", "open for hire", "open order", "open project",
    "menerima order", "terima order", "menerima proyek", "terima proyek",
    "menerima pekerjaan", "terima pekerjaan", "menerima project", "siap mengerjakan",
    "available for freelance", "hire me",
];

const DISCUSSION_GOAL_TERMS: &[&str] = &[
    "diskusi", "diskursus", "opini", "pendapat", "bahas", "membahas", "trend", "tren",
    "berita", "news", "info tentang", "apa itu", "how to", "tips", "tanya", "bertanya",
    "tanya dong", "sharing", "berbagi", "pengalaman", "review", "ulasan", "perbandingan",
    "versus", "worth it", "mending", "saran", "recommend", "curhat",
];

const INDONESIAN_GOAL_TERMS: &[&str] = &[
    "saya", "aku", "kami", "kita", "ingin", "mau", "pengen", "pingin", "cari", "mencari",
    "butuh", "membutuhkan", "perlu", "yang", "untuk", "dengan", "aplikasi", "desain",
    "pembuatan", "jasa", "bisnis", "usaha", "pelanggan", "klien", "lowongan", "loker",
    "dibutuhkan", "toko", "situs", "buat", "bikin", "dan", "atau", "dari", "ke", "di",
    "para", "orang", "sedang", "lagi", "bantu", "tolong", "sebagai", "kerja", "pekerjaan",
    "rekomendasi", "saran", "minta",
];

const INDONESIAN_QUERY_TERMS: &[&str] = &[
    "butuh", "membutuhkan", "perlu", "jasa", "bikin", "bikinin", "buat", "buatin",
    "pembuatan", "cari", "mencari", "carikan", "lowongan", "loker", "dibutuhkan", "dicari",
    "situs", "toko", "aplikasi", "webapp", "sistem", "desain", "untuk", "yang", "dengan",
    "terima", "menerima", "perusahaan", "layanan", "jual", "promo", "bahas", "diskusi",
    "pendapat", "rekomendasi", "rekomendasiin", "karyawan", "kandidat", "proyek",
    "pekerjaan", "kerja", "kue", "warung", "umkm", "ukm", "usaha", "bisnis", "kafe",
    "rumah", "kantor", "sekolah", "kampus", "klinik", "apotek", "bengkel", "laundry",
    "katering", "pernikahan", "undangan", "makanan", "minuman", "baju", "sepatu", "mebel",
    "properti", "tanah", "masakan", "laman", "olshop", "toko daring", "e-commerce",
    "online", "murah", "cepat", "profesional", "terpercaya", "berkualitas", "siap", "bantu",
    "tolong", "minta", "ingin", "mau", "pengen", "pingin", "sedang", "lagi", "orang", "para",
    "bisa", "tidak", "belum", "sudah", "dari", "dan", "atau", "di", "ke", "saya", "aku",
    "kami", "kita", "adalah", "kalau", "jika", "biar", "supaya", "inventaris", "inventori",
    "stok", "gudang", "kasir", "persediaan", "otomatisasi", "multi-harga", "multi-cabang",
    "staff", "tenaga",
];

const BUYER_QUERY_INTENT_TERMS: &[&str] = &[
    "need", "needs", "needed", "want", "wants", "wanting", "looking for",
    "searching for", "seeking", "hire", "hiring", "who can", "anyone know", "know any",
    "recommend", "recommendation", "recommendations", "recommended", "help me", "adakah",
    "ada yang bisa", "bisa bikin", "bisa bikinin", "bisa buatkan", "bisa bantu", "butuh",
    "membutuhkan", "perlu", "dicari", "cari", "mencari", "carikan", "ingin", "mau",
    "pengen", "pingin", "bikinin", "bikinkan", "buatin", "buatkan", "dibuatkan",
    "dibikinin", "dibuatin", "rekomendasi", "rekomendasiin",
];

const SELLER_QUERY_TERMS: &[&str] = &[
    "hire me", "dm me", "message me", "contact me", "hubungi saya", "hubungi kami",
    "open work", "open for work", "open commission", "open for commission", "open project",
    "open projects", "open for project", "open for projects", "open order", "open orders",
    "open for order", "open for orders", "available for work", "available for freelance",
    "available for project", "available for projects", "looking for work",
    "looking for client", "looking for clients", "looking for project",
    "looking for projects", "looking for customer", "looking for customers",
    "seeking work", "seeking client", "seeking clients", "seeking project",
    "seeking projects", "need client", "need clients", "need work", "need project",
    "need projects", "we build", "i build", "jasa saya", "layanan kami", "open order",
    "terima order", "terima jasa", "terima proyek", "menerima order", "menerima jasa",
    "menerima proyek", "siap menerima", "siap mengerjakan",
];

const JOB_QUERY_TERMS: &[&str] = &[
    "lowongan", "loker", "hiring", "vacancy", "vacancies", "job opening", "job",
    "rekrutmen", "recruitment", "career", "karir", "kirim cv", "send cv", "send your cv",
];

const INVENTORY_TOPIC_QUERY_TERMS: &[&str] = &[
    "inventory", "inventaris", "inventarisasi", "inventori", "persediaan", "stok", "stock",
    "gudang", "warehouse", "sku", "barcode", "purchase order", "purchase orders",
    "stock opname", "stok opname", "kasir", "point of sale", "erp", "crm",
    "aplikasi custom", "sistem custom", "custom app", "custom software", "custom system",
];

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn contains_word_phrase(lowered: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let bytes = lowered.as_bytes();
    let mut search_from = 0usize;
    while let Some(relative) = lowered[search_from..].find(needle) {
        let start = search_from + relative;
        let end = start + needle.len();
        let left_ok = start == 0 || !is_word_byte(bytes[start - 1]);
        let right_ok = end == bytes.len() || !is_word_byte(bytes[end]);
        if left_ok && right_ok {
            return true;
        }
        let advance = lowered[start..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        search_from = start + advance;
        if search_from >= lowered.len() {
            break;
        }
    }
    false
}

fn contains_any_word_lower(lowered: &str, needles: &[&str]) -> bool {
    needles
        .iter()
        .any(|needle| contains_word_phrase(lowered, needle))
}

fn contains_any_word_ci(text: &str, needles: &[&str]) -> bool {
    let lowered = text.to_lowercase();
    contains_any_word_lower(&lowered, needles)
}

const DEFAULT_GENERIC_BUYER_QUERIES: [&str; 12] = [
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
];

const INVENTORY_CRITERIA_TERMS: [&str; 20] = [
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
];

pub fn is_buyer_intent_plan(plan: &SearchPlan) -> bool {
    !plan.criteria.intents.is_empty()
        && plan
            .criteria
            .intents
            .iter()
            .all(|intent| intent == "needs_service")
}

pub fn is_buyer_intent_query(query: &str) -> bool {
    let cleaned = clean_phrase(query);
    if cleaned.is_empty() {
        return false;
    }
    let lowered = cleaned.to_lowercase();
    if contains_any_word_lower(&lowered, SELLER_QUERY_TERMS)
        || contains_any_word_lower(&lowered, JOB_QUERY_TERMS)
    {
        return false;
    }
    contains_any_word_lower(&lowered, BUYER_QUERY_INTENT_TERMS)
}

fn same_query(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

fn prepare_generic_candidates(candidates: &[String], language: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for candidate in candidates {
        let cleaned = clean_phrase(candidate);
        if cleaned.is_empty() || !is_buyer_intent_query(&cleaned) {
            continue;
        }
        if language == "id" && !has_indonesian_query(&cleaned) {
            continue;
        }
        if language == "en" && has_indonesian_query(&cleaned) {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            result.push(cleaned);
        }
    }
    result
}

fn select_generic_targets(candidates: &[String], limit: i64, language: &str) -> Vec<String> {
    if candidates.is_empty() {
        return Vec::new();
    }
    if language == "id" || language == "en" {
        return candidates.iter().take(1).cloned().collect();
    }
    let reserve = if limit >= 6 { 2 } else { 1 };
    let first_indonesian = candidates.iter().find(|q| has_indonesian_query(q));
    let first_english = candidates.iter().find(|q| !has_indonesian_query(q));
    let mut targets: Vec<String> = Vec::new();
    fn push_target(targets: &mut Vec<String>, value: Option<&String>) {
        if let Some(value) = value {
            if !targets.iter().any(|existing| same_query(existing, value)) {
                targets.push(value.clone());
            }
        }
    }
    if reserve >= 2 {
        push_target(&mut targets, first_indonesian);
        push_target(&mut targets, first_english);
    } else {
        push_target(&mut targets, first_indonesian.or(first_english));
    }
    for candidate in candidates {
        if targets.len() >= reserve {
            break;
        }
        push_target(&mut targets, Some(candidate));
    }
    targets.truncate(reserve);
    targets
}

pub fn ensure_generic_buyer_queries(
    queries: &[String],
    raw_candidates: &[String],
    limit: i64,
    language: &str,
) -> Vec<String> {
    let safe_limit = limit.max(1) as usize;
    let mut result: Vec<String> = queries.iter().take(safe_limit).cloned().collect();
    let candidates = prepare_generic_candidates(raw_candidates, language);
    if candidates.is_empty() {
        return result;
    }
    if result
        .iter()
        .any(|query| candidates.iter().any(|candidate| same_query(candidate, query)))
    {
        return result;
    }
    let targets = select_generic_targets(&candidates, safe_limit as i64, language);
    if targets.is_empty() {
        return result;
    }
    let missing: Vec<String> = targets
        .iter()
        .filter(|target| !result.iter().any(|query| same_query(query, target)))
        .cloned()
        .collect();
    if missing.is_empty() {
        return result;
    }
    for target in missing {
        if result.iter().any(|query| same_query(query, &target)) {
            continue;
        }
        if result.len() < safe_limit {
            result.push(target);
            continue;
        }
        let mut replace_index: Option<usize> = None;
        for index in (0..result.len()).rev() {
            if !targets
                .iter()
                .any(|reserved| same_query(reserved, &result[index]))
            {
                replace_index = Some(index);
                break;
            }
        }
        if let Some(index) = replace_index {
            result[index] = target;
        }
    }
    result
}

pub fn ensure_inventory_buyer_queries(
    plan: SearchPlan,
    rules_plan: &SearchPlan,
    max_queries: i64,
    language: &str,
    keywords: &[String],
) -> SearchPlan {
    if !is_buyer_intent_plan(&plan) {
        return plan;
    }
    let limit = max_queries.max(1);
    if limit < 2 {
        return plan;
    }
    let mut queries: Vec<String> = plan.queries.iter().take(limit as usize).cloned().collect();
    if queries
        .iter()
        .any(|query| contains_any_word_ci(query, INVENTORY_TOPIC_QUERY_TERMS))
    {
        return plan;
    }
    let rules_inventory: Vec<String> = rules_plan
        .queries
        .iter()
        .filter(|query| {
            is_buyer_intent_query(query)
                && contains_any_word_ci(query, INVENTORY_TOPIC_QUERY_TERMS)
        })
        .cloned()
        .collect();
    if rules_inventory.is_empty() {
        return plan;
    }
    let matches_language = |query: &str| match language {
        "id" => has_indonesian_query(query),
        "en" => !has_indonesian_query(query),
        _ => true,
    };
    let candidates: Vec<String> = rules_inventory
        .into_iter()
        .filter(|query| matches_language(query))
        .collect();
    if candidates.is_empty() {
        return plan;
    }
    let max_add = if language == "all" && limit >= 8 { 2 } else { 1 };
    let leading_count = clean_keywords(keywords, limit as usize).len().min(queries.len());
    let mut seen: HashSet<String> = queries
        .iter()
        .map(|query| query.trim().to_lowercase())
        .collect();
    let mut injected: HashSet<String> = HashSet::new();
    let mut replace_index = queries.len() as i64 - 1;
    let mut added = 0i64;
    for candidate in candidates {
        if added >= max_add {
            break;
        }
        let key = candidate.trim().to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        if (queries.len() as i64) < limit {
            queries.push(candidate.clone());
        } else {
            while replace_index >= leading_count as i64
                && injected.contains(&queries[replace_index as usize].trim().to_lowercase())
            {
                replace_index -= 1;
            }
            if replace_index < leading_count as i64 {
                break;
            }
            let removed_key = queries[replace_index as usize].trim().to_lowercase();
            seen.remove(&removed_key);
            queries[replace_index as usize] = candidate.clone();
            replace_index -= 1;
        }
        seen.insert(key.clone());
        injected.insert(key);
        added += 1;
    }
    if added > 0 {
        queries.truncate(limit as usize);
        SearchPlan {
            queries,
            ..plan
        }
    } else {
        plan
    }
}

pub fn ensure_inventory_criteria(plan: SearchPlan, rules_plan: &SearchPlan) -> SearchPlan {
    if !is_buyer_intent_plan(&plan) {
        return plan;
    }
    let current = &plan.criteria.include_keywords;
    if current.is_empty() {
        return plan;
    }
    let current_set: HashSet<String> = current
        .iter()
        .map(|keyword| keyword.trim().to_lowercase())
        .collect();
    let rule_keywords: HashSet<String> = rules_plan
        .criteria
        .include_keywords
        .iter()
        .map(|keyword| keyword.to_lowercase())
        .collect();
    let additions: Vec<String> = INVENTORY_CRITERIA_TERMS
        .iter()
        .filter(|term| rule_keywords.contains(**term) && !current_set.contains(**term))
        .take(14)
        .map(|term| term.to_string())
        .collect();
    if additions.is_empty() {
        return plan;
    }
    let max = 30usize.min(20.max(current.len() + additions.len()));
    let merged = clean_keywords(
        &current
            .iter()
            .cloned()
            .chain(additions.into_iter())
            .collect::<Vec<_>>(),
        max,
    );
    if merged.len() == current.len() {
        return plan;
    }
    let mut next = plan;
    next.criteria.include_keywords = merged;
    next
}

pub fn balance_plan_languages(
    plan: SearchPlan,
    rules_plan: &SearchPlan,
    goal: &str,
    max_queries: i64,
    language: &str,
    keywords: &[String],
) -> SearchPlan {
    let limit = max_queries.max(1) as usize;
    let queries: Vec<String> = plan.queries.iter().take(limit).cloned().collect();
    if queries.is_empty() {
        return plan;
    }
    let buyer_plan = is_buyer_intent_plan(&plan);
    let generic_candidates: Vec<String> = if buyer_plan {
        rules_plan
            .queries
            .iter()
            .filter(|query| is_buyer_intent_query(query))
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    let finalize_queries = |next_queries: Vec<String>| -> Vec<String> {
        if buyer_plan {
            ensure_generic_buyer_queries(&next_queries, &generic_candidates, limit as i64, language)
        } else {
            next_queries
        }
    };

    if language == "id" || language == "en" {
        let matches_language = |query: &str| {
            if language == "id" {
                has_indonesian_query(query)
            } else {
                !has_indonesian_query(query)
            }
        };
        let leading_keywords: HashSet<String> = keywords
            .iter()
            .map(|keyword| keyword.trim().to_lowercase())
            .filter(|keyword| !keyword.is_empty())
            .collect();
        let mut enforced: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let push_query = |query: &str, enforced: &mut Vec<String>, seen: &mut HashSet<String>| {
            let key = query.trim().to_lowercase();
            if key.is_empty() || seen.contains(&key) {
                return;
            }
            seen.insert(key);
            enforced.push(query.to_string());
        };
        for query in &queries {
            if leading_keywords.contains(&query.trim().to_lowercase()) || matches_language(query) {
                push_query(query, &mut enforced, &mut seen);
            }
            if enforced.len() >= limit {
                break;
            }
        }
        for query in &rules_plan.queries {
            if enforced.len() >= limit {
                break;
            }
            if buyer_plan && !is_buyer_intent_query(query) {
                continue;
            }
            if matches_language(query) {
                push_query(query, &mut enforced, &mut seen);
            }
        }
        if enforced.is_empty() {
            for query in &rules_plan.queries {
                if enforced.len() >= limit {
                    break;
                }
                if buyer_plan && !is_buyer_intent_query(query) {
                    continue;
                }
                push_query(query, &mut enforced, &mut seen);
            }
        }
        return if !enforced.is_empty() {
            enforced.truncate(limit);
            SearchPlan {
                queries: finalize_queries(enforced),
                ..plan
            }
        } else {
            plan
        };
    }

    let has_indonesian = queries.iter().any(|query| has_indonesian_query(query));
    let has_english = queries.iter().any(|query| !has_indonesian_query(query));

    if limit == 1 {
        let wants_indonesian = is_likely_indonesian_goal(goal);
        if wants_indonesian && !has_indonesian {
            if let Some(replacement) = rules_plan
                .queries
                .iter()
                .find(|query| has_indonesian_query(query))
            {
                return SearchPlan {
                    queries: finalize_queries(vec![replacement.clone()]),
                    ..plan
                };
            }
        } else if !wants_indonesian && has_indonesian {
            if let Some(replacement) = rules_plan
                .queries
                .iter()
                .find(|query| !has_indonesian_query(query))
            {
                return SearchPlan {
                    queries: finalize_queries(vec![replacement.clone()]),
                    ..plan
                };
            }
        }
        return if buyer_plan {
            SearchPlan {
                queries: finalize_queries(queries),
                ..plan
            }
        } else {
            plan
        };
    }
    if has_indonesian && has_english {
        return if buyer_plan {
            SearchPlan {
                queries: finalize_queries(queries),
                ..plan
            }
        } else {
            plan
        };
    }

    let missing_indonesian = !has_indonesian;
    let extras: Vec<String> = rules_plan
        .queries
        .iter()
        .filter(|query| {
            (missing_indonesian && has_indonesian_query(query)
                || !missing_indonesian && !has_indonesian_query(query))
                && (!buyer_plan || is_buyer_intent_query(query))
        })
        .cloned()
        .collect();
    if extras.is_empty() {
        return plan;
    }

    let max_added = 1usize.max((limit + 1) / 2);
    let mut balanced = queries.clone();
    let mut added = 0usize;
    let mut replace_index = balanced.len() as i64 - 1;
    for extra in extras {
        if added >= max_added {
            break;
        }
        if balanced
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&extra))
        {
            continue;
        }
        if balanced.len() < limit {
            balanced.push(extra);
        } else if replace_index >= 0 {
            balanced[replace_index as usize] = extra;
            replace_index -= 1;
        } else {
            break;
        }
        added += 1;
    }
    if added > 0 {
        SearchPlan {
            queries: finalize_queries(balanced),
            ..plan
        }
    } else if buyer_plan {
        SearchPlan {
            queries: finalize_queries(queries),
            ..plan
        }
    } else {
        plan
    }
}

pub fn top_up_buyer_plan_queries(
    plan: SearchPlan,
    rules_plan: &SearchPlan,
    max_queries: i64,
    language: &str,
) -> SearchPlan {
    if !is_buyer_intent_plan(&plan) {
        return plan;
    }
    let limit = max_queries.max(1) as usize;
    let mut queries: Vec<String> = plan.queries.iter().take(limit).cloned().collect();
    let mut seen: HashSet<String> = queries
        .iter()
        .map(|query| query.trim().to_lowercase())
        .collect();
    let matches_language = |query: &str| match language {
        "id" => has_indonesian_query(query),
        "en" => !has_indonesian_query(query),
        _ => true,
    };
    let mut added = 0usize;
    for query in &rules_plan.queries {
        if queries.len() >= limit {
            break;
        }
        if !is_buyer_intent_query(query) || !matches_language(query) {
            continue;
        }
        let key = query.trim().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        queries.push(query.clone());
        added += 1;
    }
    let generic: Vec<String> = rules_plan
        .queries
        .iter()
        .filter(|query| is_buyer_intent_query(query))
        .cloned()
        .collect();
    let final_queries = ensure_generic_buyer_queries(&queries, &generic, limit as i64, language);
    let changed = added > 0
        || final_queries
            .iter()
            .zip(queries.iter())
            .any(|(left, right)| left != right)
        || final_queries.len() != queries.len();
    if changed {
        SearchPlan {
            queries: final_queries,
            ..plan
        }
    } else {
        plan
    }
}

pub fn balance_plan_criteria_languages(plan: SearchPlan, rules_plan: &SearchPlan) -> SearchPlan {
    let max = 24usize;
    let current = &plan.criteria.include_keywords;
    if current.is_empty() {
        return plan;
    }
    let has_indonesian = current.iter().any(|keyword| has_indonesian_query(keyword));
    let has_english = current
        .iter()
        .any(|keyword| !has_indonesian_query(keyword));
    if has_indonesian && has_english {
        return plan;
    }
    let want_indonesian = !has_indonesian;
    let extras: Vec<String> = rules_plan
        .criteria
        .include_keywords
        .iter()
        .filter(|keyword| {
            if want_indonesian {
                has_indonesian_query(keyword)
            } else {
                !has_indonesian_query(keyword)
            }
        })
        .cloned()
        .collect();
    if extras.is_empty() {
        return plan;
    }
    let reserve = 4usize.min(extras.len()).min(max);
    let base: Vec<String> = current
        .iter()
        .take(max.saturating_sub(reserve))
        .cloned()
        .collect();
    let merged = clean_keywords(
        &base.into_iter().chain(extras).collect::<Vec<_>>(),
        max,
    );
    if merged.len() == current.len() {
        return plan;
    }
    let mut next = plan;
    next.criteria.include_keywords = merged;
    next
}

#[allow(clippy::too_many_arguments)]
pub fn normalize_raw_search_plan(
    raw: &Value,
    max_queries: i64,
    keywords: &[String],
    language: &str,
    generic_queries: &[String],
) -> Option<SearchPlan> {
    let max_q = max_queries.max(1) as usize;
    let raw_queries: Vec<String> = raw
        .get("queries")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let criteria_raw = raw.get("criteria").and_then(Value::as_object);
    let post_intents = ["needs_service", "hiring", "offering_service", "discussion", "other"];
    let mut intents: Vec<String> = Vec::new();
    if let Some(items) = criteria_raw
        .and_then(|c| c.get("intents"))
        .and_then(Value::as_array)
    {
        for item in items.iter().filter_map(Value::as_str) {
            if post_intents.contains(&item) && !intents.iter().any(|existing| existing == item) {
                intents.push(item.to_string());
            }
        }
    }
    let buyer_plan = !intents.is_empty() && intents.iter().all(|intent| intent == "needs_service");
    let usable_raw_queries: Vec<String> = if buyer_plan {
        raw_queries
            .into_iter()
            .filter(|query| is_buyer_intent_query(query))
            .collect()
    } else {
        raw_queries
    };
    let leading = clean_keywords(keywords, max_q);
    let mut queries = clean_queries(&usable_raw_queries, max_q, &leading);
    if queries.is_empty() {
        return None;
    }
    if buyer_plan && queries.len() >= max_q {
        let default_generic: Vec<String> = DEFAULT_GENERIC_BUYER_QUERIES
            .iter()
            .map(|value| value.to_string())
            .collect();
        let generic = if generic_queries.is_empty() {
            &default_generic
        } else {
            &generic_queries.to_vec()
        };
        queries = ensure_generic_buyer_queries(&queries, generic, max_q as i64, language);
    }
    let include_keywords = criteria_raw
        .and_then(|c| c.get("include_keywords"))
        .and_then(Value::as_array)
        .map(|items| {
            clean_keywords(
                &items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                24,
            )
        })
        .unwrap_or_default();
    let exclude_keywords = criteria_raw
        .and_then(|c| c.get("exclude_keywords"))
        .and_then(Value::as_array)
        .map(|items| {
            clean_keywords(
                &items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                16,
            )
        })
        .unwrap_or_default();
    let relevant_only = criteria_raw
        .and_then(|c| c.get("relevant_only"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let summary = raw
        .get("summary")
        .and_then(Value::as_str)
        .map(clean_phrase)
        .filter(|text| text.chars().count() >= 3)
        .map(|text| text.chars().take(200).collect::<String>())
        .unwrap_or_else(|| "Matched posts based on your goal.".to_string());
    Some(SearchPlan {
        summary,
        queries,
        criteria: SearchPlanCriteria {
            intents,
            include_keywords,
            exclude_keywords,
            relevant_only,
        },
        source: "ai".to_string(),
    })
}

pub fn has_website_or_developer_topic(goal: &str) -> bool {
    let lowered = goal.to_lowercase();
    contains_any_word_lower(&lowered, WEBSITE_TOPIC_TERMS)
        || contains_any_word_lower(&lowered, INVENTORY_TOPIC_TERMS)
        || contains_any_word_lower(&lowered, DEVELOPER_TOPIC_TERMS)
}

pub fn has_indonesian_query(query: &str) -> bool {
    contains_any_word_ci(query, INDONESIAN_QUERY_TERMS)
}

pub fn is_likely_indonesian_goal(goal: &str) -> bool {
    contains_any_word_ci(goal, INDONESIAN_GOAL_TERMS)
}

const STOP_WORDS: &[&str] = &[
    "saya", "aku", "kami", "kita", "ingin", "mau", "pengen", "pingin", "mencari", "cari",
    "carikan", "info", "informasi", "yang", "butuh", "membutuhkan", "need", "needs", "needed",
    "want", "wants", "looking", "for", "find", "search", "searching", "customer", "customers",
    "pelanggan", "calon", "client", "clients", "klien", "orang", "post", "posts", "threads",
    "thread", "tentang", "about", "dan", "and", "atau", "or", "di", "ke", "dari", "untuk",
    "dengan", "with", "jasa", "service", "services", "lowongan", "loker", "hiring", "kerja",
    "pekerjaan", "job", "vacancy", "rekrutmen", "recruitment", "dibutuhkan", "open", "opening",
    "position", "posisi", "sedang", "lagi", "the", "a", "an", "of", "to", "in", "on", "that",
    "who", "i", "we", "my", "our", "me", "us", "you", "your", "are", "is", "am", "be", "been",
    "can", "could", "would", "should", "do", "does", "did", "please", "help", "helping", "get",
    "getting", "some", "any", "someone", "somebody", "anyone", "people", "person", "folks",
    "there", "here", "have", "has", "having", "from", "this", "these", "those", "tidak",
    "nggak", "ngga", "enggak", "gak", "ga", "bisa", "dapat", "tolong", "bantu", "bantuin",
    "tolongin", "bantuan", "rekomendasi", "rekomendasiin", "seorang", "para", "ada", "perlu",
    "sebuah", "buat", "bikin", "membuat", "pembuatan", "buatin", "bikinin", "dibuatkan",
    "sebagai", "menjadi", "jadi", "bidang", "bagian", "role", "as",
];

const WEBSITE_INCLUDE_KEYWORDS: &[&str] = &[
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
    "kasir",
    "pos",
    "point of sale",
    "toko online",
    "online store",
    "e-commerce",
    "ecommerce",
    "landing page",
    "company profile",
    "company profile website",
    "redesign",
    "website redesign",
    "web developer",
    "developer",
    "programmer",
    "pemrogram",
    "pengembang web",
    "frontend",
    "backend",
    "fullstack",
    "full stack",
    "software engineer",
    "software developer",
    "jasa website",
    "jasa pembuatan website",
    "web agency",
    "digital agency",
    "freelancer",
];

const BUYER_QUERIES_ID: &[&str] = &[
    "bikinin website",
    "butuh website",
    "cari jasa website",
    "butuh aplikasi inventory",
    "butuh jasa website",
    "butuh dibuatkan website",
    "butuh sistem stok",
    "butuh aplikasi custom",
    "butuh laporan stok",
    "butuh aplikasi kasir",
    "cari web developer",
    "butuh landing page",
    "butuh toko online",
    "butuh redesign website",
    "cari pembuat website",
    "butuh aplikasi web",
    "butuh web developer",
    "cari jasa pembuatan website",
    "butuh sistem inventory",
    "rekomendasi jasa website",
];

const BUYER_QUERIES_EN: &[&str] = &[
    "need a website",
    "need a web app",
    "looking for web developer",
    "need an inventory app",
    "need a web developer",
    "website developer needed",
    "need custom inventory software",
    "need a stock management system",
    "need a custom web app",
    "need custom app developer",
    "need website for business",
    "need a landing page",
    "need an online store",
    "need website redesign",
    "looking for website designer",
    "need ecommerce website",
    "hire web developer",
    "looking for web designer",
    "need inventory system",
    "recommend a web developer",
];

const HIRING_QUERIES_ID: &[&str] = &[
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
];

const HIRING_QUERIES_EN: &[&str] = &[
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
];

const OFFERING_QUERIES_ID: &[&str] = &[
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
    "pembuatan website",
    "jasa pembuatan web",
    "jasa bikin landing page",
    "jasa pembuatan toko online",
    "jasa aplikasi web",
    "jasa pembuatan aplikasi",
    "jasa web developer",
    "jasa redesign website",
    "jasa pembuatan company profile",
    "buka jasa website",
];

const OFFERING_QUERIES_EN: &[&str] = &[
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
];

fn contains_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| text.contains(needle))
}

fn clean_phrase(value: &str) -> String {
    value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn clean_keywords(values: &[String], max: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in values {
        let cleaned = clean_phrase(raw);
        let len = cleaned.chars().count();
        if len < 2 || len > 80 {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned);
            if out.len() >= max {
                break;
            }
        }
    }
    out
}

pub fn clean_queries(values: &[String], max_queries: usize, leading: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in leading.iter().chain(values.iter()) {
        let cleaned = clean_phrase(raw)
            .trim_matches(|c| matches!(c, '"' | '\'' | '#'))
            .trim()
            .to_string();
        let len = cleaned.chars().count();
        if len < 2 || len > 100 {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned);
            if out.len() >= max_queries {
                break;
            }
        }
    }
    out
}

fn extract_generic_topic(goal: &str, keywords: &[String]) -> String {
    let cleaned_keywords = clean_keywords(keywords, 20);
    if let Some(first) = cleaned_keywords.first() {
        return first.to_lowercase().chars().take(60).collect();
    }
    let stop_set: HashSet<&str> = STOP_WORDS.iter().copied().collect();
    let normalized: String = goal
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c.is_whitespace() {
                c
            } else {
                ' '
            }
        })
        .collect();
    let words: Vec<&str> = normalized
        .split_whitespace()
        .filter(|word| !stop_set.contains(*word))
        .take(3)
        .collect();
    words.join(" ").chars().take(60).collect()
}

fn indonesian_to_english_word(word: &str) -> &str {
    match word {
        "desain" => "design",
        "situs" => "website",
        "toko" => "store",
        "aplikasi" => "app",
        "pengembang" => "developer",
        "pemrogram" => "programmer",
        "pemasaran" => "marketing",
        "konten" => "content",
        "foto" => "photo",
        "fotografi" => "photography",
        "kafe" => "cafe",
        "restoran" => "restaurant",
        "pernikahan" => "wedding",
        "fesyen" => "fashion",
        "properti" => "property",
        "pendidikan" => "education",
        "kesehatan" => "health",
        "wisata" => "travel",
        "layanan" => "services",
        "produk" => "product",
        "usaha" => "business",
        "bisnis" => "business",
        "pelanggan" => "customer",
        "klien" => "client",
        "grafis" => "graphics",
        "video" => "video",
        "musik" => "music",
        "acara" => "event",
        "undangan" => "invitation",
        "kue" => "cake",
        "kuliner" => "culinary",
        "makanan" => "food",
        "minuman" => "beverage",
        "baju" => "clothing",
        "sepatu" => "shoes",
        "mebel" => "furniture",
        "rumah" => "house",
        "apartemen" => "apartment",
        "perusahaan" => "company",
        "karyawan" => "employee",
        "kandidat" => "candidate",
        "pekerjaan" => "job",
        "admin" => "admin",
        "administrasi" => "administration",
        "akuntansi" => "accounting",
        "keuangan" => "finance",
        "penulis" => "writer",
        "asisten" => "assistant",
        "kasir" => "cashier",
        "gudang" => "warehouse",
        "otomatisasi" => "automation",
        _ => word,
    }
}

fn english_topic_variant(topic: &str) -> String {
    let normalized = topic.trim().to_lowercase();
    let phrase_pairs = [
        ("desain logo", "logo design"),
        ("desain grafis", "graphic design"),
        ("desain web", "web design"),
        ("aplikasi web", "web application"),
        ("aplikasi mobile", "mobile app"),
        ("toko online", "online store"),
        ("situs web", "website"),
        ("profil perusahaan", "company profile"),
        ("toko kue", "bakery"),
        ("rumah makan", "restaurant"),
    ];
    for (id, en) in phrase_pairs {
        if normalized == id {
            return en.to_string();
        }
    }
    let mut translated = normalized.clone();
    for (id, en) in phrase_pairs {
        if translated.contains(id) {
            translated = translated.replacen(id, en, 1);
            break;
        }
    }
    translated
        .split_whitespace()
        .map(indonesian_to_english_word)
        .collect::<Vec<_>>()
        .join(" ")
}

fn topic_synonyms(topic: &str) -> Vec<String> {
    let mut out = Vec::new();
    for word in topic.to_lowercase().split_whitespace() {
        let syns: &[&str] = match word {
            "desain" => &["design"],
            "design" => &["desain"],
            "grafis" => &["graphics", "graphic"],
            "foto" => &["photo", "fotografi", "photography"],
            "fotografi" => &["photography", "foto"],
            "kafe" => &["cafe", "coffee shop"],
            "cafe" => &["kafe"],
            "restoran" => &["restaurant"],
            "restaurant" => &["restoran"],
            "kue" => &["cake", "bakery"],
            "kuliner" => &["culinary", "food"],
            "makanan" => &["food"],
            "pernikahan" => &["wedding"],
            "properti" => &["property"],
            "pendidikan" => &["education"],
            "kesehatan" => &["health"],
            "wisata" => &["travel", "tourism"],
            "admin" => &["administrator", "administrasi"],
            "administrasi" => &["administration", "admin"],
            "akuntansi" => &["accounting"],
            "accounting" => &["akuntansi"],
            "keuangan" => &["finance"],
            "finance" => &["keuangan"],
            "penulis" => &["writer", "copywriter"],
            "writer" => &["penulis"],
            "asisten" => &["assistant"],
            "assistant" => &["asisten"],
            "pemasaran" => &["marketing"],
            "marketing" => &["pemasaran"],
            "konten" => &["content"],
            "content" => &["konten"],
            _ => &[],
        };
        for syn in syns {
            out.push((*syn).to_string());
        }
    }
    out
}

fn detect_goal_intent(goal: &str) -> &'static str {
    let lowered = goal.to_lowercase();
    if contains_any_word_lower(&lowered, JOB_GOAL_TERMS) {
        return "hiring";
    }
    if contains_any_word_lower(&lowered, OFFERING_GOAL_TERMS)
        && !contains_any(&lowered, &["butuh", "need", "cari", "mencari", "looking for"])
    {
        return "offering_service";
    }
    if contains_any_word_lower(&lowered, DISCUSSION_GOAL_TERMS) {
        return "discussion";
    }
    "needs_service"
}

fn rotate_list<T: Clone>(items: &[T], rotation_seed: Option<i64>, salt: i64) -> Vec<T> {
    let mut out = items.to_vec();
    if out.len() <= 1 {
        return out;
    }
    let Some(seed) = rotation_seed else {
        return out;
    };
    let len = out.len() as i64;
    let shift = (seed + salt).rem_euclid(len) as usize;
    if shift > 0 {
        out.rotate_left(shift);
    }
    out
}

pub fn rotate_queries_deterministically(
    queries: Vec<String>,
    rotation_seed: Option<i64>,
) -> Vec<String> {
    rotate_list(&queries, rotation_seed, 0)
}

fn select_candidate_queries(
    id_candidates: &[String],
    en_candidates: &[String],
    language: &str,
    max_queries: usize,
    prefer_indonesian: bool,
    rotation_seed: Option<i64>,
) -> Vec<String> {
    let id = rotate_list(id_candidates, rotation_seed, 0);
    let en = rotate_list(en_candidates, rotation_seed, 1);
    if language == "id" {
        return id.into_iter().take(max_queries).collect();
    }
    if language == "en" {
        return en.into_iter().take(max_queries).collect();
    }
    if max_queries <= 1 {
        return if prefer_indonesian {
            id.into_iter().take(1).collect()
        } else {
            en.into_iter().take(1).collect()
        };
    }
    let pairs = id.len().max(en.len());
    let mut result = Vec::new();
    for index in 0..pairs {
        if result.len() >= max_queries {
            break;
        }
        let first = if prefer_indonesian {
            id.get(index)
        } else {
            en.get(index)
        };
        let second = if prefer_indonesian {
            en.get(index)
        } else {
            id.get(index)
        };
        if let Some(value) = first {
            result.push(value.clone());
        }
        if result.len() < max_queries {
            if let Some(value) = second {
                result.push(value.clone());
            }
        }
    }
    result
}

const LEARNED_PLAN_MAX_TERMS: usize = 10;

fn normalize_learned_plan_term(value: &str, max_length: usize) -> String {
    let mapped: String = value
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || ch.is_whitespace() || ch == '-' {
                ch
            } else {
                ' '
            }
        })
        .collect();
    let cleaned = clean_phrase(&mapped).to_lowercase();
    cleaned
        .chars()
        .take(max_length)
        .collect::<String>()
        .trim()
        .to_string()
}

fn plan_signal_matches(text: &str, signal: &str) -> bool {
    let needle = clean_phrase(signal).to_lowercase();
    if needle.is_empty() {
        return false;
    }
    let haystack = format!(" {} ", clean_phrase(&text.to_lowercase()));
    haystack.contains(&format!(" {needle} "))
}

fn preference_string_array(preferences: Option<&Value>, key: &str) -> Vec<String> {
    preferences
        .and_then(|value| value.get(key))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn learned_queries_for_term(term: &str, intent: &str, language: &str) -> Vec<String> {
    let (id, en): (Vec<String>, Vec<String>) = match intent {
        "hiring" => (
            vec![
                format!("lowongan {term}"),
                format!("loker {term}"),
                format!("butuh {term}"),
            ],
            vec![
                format!("hiring {term}"),
                format!("{term} job"),
                format!("looking for {term}"),
            ],
        ),
        "offering_service" => (
            vec![format!("jasa {term}"), format!("bikin {term}")],
            vec![
                format!("{term} services"),
                format!("freelance {term}"),
            ],
        ),
        "discussion" => (
            vec![format!("diskusi {term}"), format!("rekomendasi {term}")],
            vec![
                format!("{term} discussion"),
                format!("recommendations for {term}"),
            ],
        ),
        _ => (
            vec![format!("butuh {term}"), format!("cari {term}")],
            vec![
                format!("need {term}"),
                format!("looking for {term}"),
            ],
        ),
    };
    if language == "id" {
        id
    } else if language == "en" {
        en
    } else {
        let mut out = Vec::new();
        for (index, query) in id.into_iter().enumerate() {
            out.push(query);
            if let Some(english) = en.get(index) {
                out.push(english.clone());
            }
        }
        out
    }
}

/// Personalizes a search plan with deterministic signals learned from the
/// user's Relevant / Not relevant feedback. Mirrors
/// `applyLearnedPreferencesToPlan` in `lib/search-plan.ts`.
pub fn apply_learned_preferences_to_plan(
    mut plan: SearchPlan,
    preferences: Option<&Value>,
    max_queries: i64,
    language: &str,
) -> SearchPlan {
    let Some(preferences) = preferences else {
        return plan;
    };
    if !preferences.is_object() {
        return plan;
    }
    let max_q = max_queries.max(1) as usize;
    let mut suppressed_signals: Vec<String> = preference_string_array(Some(preferences), "suppressedKeywords")
        .into_iter()
        .chain(preference_string_array(Some(preferences), "suppressedTopics"))
        .map(|term| normalize_learned_plan_term(&term, 80))
        .filter(|term| !term.is_empty())
        .collect();
    suppressed_signals.sort();
    suppressed_signals.dedup();

    let mut seen_terms: HashSet<String> = HashSet::new();
    let mut preferred_terms: Vec<String> = Vec::new();
    for raw in preference_string_array(Some(preferences), "preferredTopics")
        .into_iter()
        .chain(preference_string_array(Some(preferences), "preferredKeywords"))
    {
        let term = normalize_learned_plan_term(&raw, 60);
        if term.chars().count() < 2 || !seen_terms.insert(term.clone()) {
            continue;
        }
        if suppressed_signals
            .iter()
            .any(|signal| plan_signal_matches(&term, signal) || plan_signal_matches(signal, &term))
        {
            continue;
        }
        preferred_terms.push(term);
    }
    if preferred_terms.is_empty() {
        return plan;
    }

    let intent = if plan
        .criteria
        .intents
        .iter()
        .any(|intent| intent == "needs_service")
    {
        "needs_service".to_string()
    } else {
        plan.criteria
            .intents
            .first()
            .cloned()
            .unwrap_or_else(|| "needs_service".to_string())
    };
    let mut generated: Vec<String> = Vec::new();
    for term in preferred_terms.iter().take(LEARNED_PLAN_MAX_TERMS) {
        generated.extend(learned_queries_for_term(term, &intent, language));
    }
    let generated = clean_queries(&generated, (max_q * 2).max(8), &[]);
    let existing_queries: HashSet<String> = plan
        .queries
        .iter()
        .map(|query| query.to_lowercase())
        .collect();
    let fresh_learned: Vec<String> = generated
        .into_iter()
        .filter(|query| !existing_queries.contains(&query.to_lowercase()))
        .collect();
    let slot_cap = (((max_q + 2) / 3).max(1)).min(5);
    let limited_learned: Vec<String> = fresh_learned.into_iter().take(slot_cap).collect();
    if !limited_learned.is_empty() && max_q >= 2 {
        let head_count = if max_q >= 4 {
            plan.queries.len().min(2)
        } else {
            plan.queries.len().min(1)
        };
        let mut next: Vec<String> = plan.queries[..head_count].to_vec();
        next.extend(limited_learned);
        let mut seen: HashSet<String> = next.iter().map(|query| query.to_lowercase()).collect();
        for query in plan.queries.iter().skip(head_count) {
            if next.len() >= max_q {
                break;
            }
            if seen.insert(query.to_lowercase()) {
                next.push(query.clone());
            }
        }
        plan.queries = next.into_iter().take(max_q).collect();
    }

    // Keep an active include-keyword filter when adding learned terms: an empty
    // filter means "any topic", so seeding it would narrow valid goal matches.
    let mut include_keywords = plan.criteria.include_keywords.clone();
    if !include_keywords.is_empty() {
        let mut seen_include: HashSet<String> = include_keywords
            .iter()
            .map(|keyword| keyword.to_lowercase())
            .collect();
        let mut added_include_keywords = 0usize;
        for term in &preferred_terms {
            if added_include_keywords >= LEARNED_PLAN_MAX_TERMS {
                break;
            }
            if seen_include.insert(term.to_lowercase()) {
                include_keywords.push(term.clone());
                added_include_keywords += 1;
            }
        }
    }
    plan.criteria.include_keywords = include_keywords;
    plan
}

pub fn plan_search_with_rules(
    goal: &str,
    keywords: &[String],
    max_queries: i64,
    language: &str,
    rotation_seed: Option<i64>,
) -> SearchPlan {
    plan_search_with_rules_and_preferences(goal, keywords, max_queries, language, rotation_seed, None)
}

pub fn plan_search_with_rules_and_preferences(
    goal: &str,
    keywords: &[String],
    max_queries: i64,
    language: &str,
    rotation_seed: Option<i64>,
    preferences: Option<&Value>,
) -> SearchPlan {
    let max_q = max_queries.max(1) as usize;
    let cleaned_goal = clean_phrase(goal).chars().take(300).collect::<String>();
    let cleaned_keywords = clean_keywords(keywords, max_q);
    let intent = detect_goal_intent(&cleaned_goal);

    let lowered_goal = cleaned_goal.to_lowercase();
    let has_inventory = contains_any_word_lower(&lowered_goal, INVENTORY_TOPIC_TERMS);
    let has_website = contains_any_word_lower(&lowered_goal, WEBSITE_TOPIC_TERMS) || has_inventory;
    let has_developer = contains_any_word_lower(&lowered_goal, DEVELOPER_TOPIC_TERMS);
    let is_web_topic = has_website || has_developer;

    let generic_topic = extract_generic_topic(&cleaned_goal, &cleaned_keywords);
    let english_topic = if generic_topic.is_empty() {
        String::new()
    } else {
        english_topic_variant(&generic_topic)
    };

    let topic_label = if has_inventory {
        "inventory / custom business app".to_string()
    } else if has_website && has_developer {
        "website / web developer".to_string()
    } else if has_website {
        "website".to_string()
    } else if has_developer {
        "web developer".to_string()
    } else if !generic_topic.is_empty() {
        generic_topic.clone()
    } else {
        "the topic".to_string()
    };

    let (id_candidates, en_candidates): (Vec<String>, Vec<String>) = if is_web_topic {
        match intent {
            "hiring" => (
                HIRING_QUERIES_ID.iter().map(|s| s.to_string()).collect(),
                HIRING_QUERIES_EN.iter().map(|s| s.to_string()).collect(),
            ),
            "offering_service" => (
                OFFERING_QUERIES_ID.iter().map(|s| s.to_string()).collect(),
                OFFERING_QUERIES_EN.iter().map(|s| s.to_string()).collect(),
            ),
            _ => (
                BUYER_QUERIES_ID.iter().map(|s| s.to_string()).collect(),
                BUYER_QUERIES_EN.iter().map(|s| s.to_string()).collect(),
            ),
        }
    } else if !generic_topic.is_empty() {
        let t = generic_topic.as_str();
        let en = if english_topic.is_empty() {
            t
        } else {
            english_topic.as_str()
        };
        match intent {
            "hiring" => (
                vec![
                    format!("lowongan {t}"),
                    format!("loker {t}"),
                    format!("dibutuhkan {t}"),
                    format!("lowongan kerja {t}"),
                    format!("dicari {t}"),
                    format!("butuh {t}"),
                    format!("loker kerja {t}"),
                    format!("open recruitment {t}"),
                    format!("rekrutmen {t}"),
                    format!("lowongan staff {t}"),
                    format!("lowongan {t} remote"),
                    format!("lowongan {t} terbaru"),
                    format!("cari kandidat {t}"),
                    format!("hiring {t}"),
                    format!("butuh tenaga {t}"),
                    format!("lowongan freelance {t}"),
                    format!("loker {t} jakarta"),
                    format!("lowongan {t} bandung"),
                    format!("info loker {t}"),
                    format!("cari {t}"),
                ],
                vec![
                    format!("hiring {en}"),
                    format!("{en} job"),
                    format!("{en} hiring"),
                    format!("we are hiring {en}"),
                    format!("looking for {en}"),
                    format!("{en} wanted"),
                    format!("{en} vacancy"),
                    format!("{en} position"),
                    format!("{en} opening"),
                    format!("remote {en} job"),
                    format!("{en} recruitment"),
                    format!("need {en}"),
                    format!("seeking {en}"),
                    format!("{en} role"),
                    format!("{en} career"),
                    format!("{en} needed"),
                    format!("open {en} position"),
                    format!("{en} freelance"),
                    format!("{en} specialist wanted"),
                    format!("join our team {en}"),
                ],
            ),
            "offering_service" => (
                vec![
                    format!("jasa {t}"),
                    format!("terima jasa {t}"),
                    format!("open jasa {t}"),
                    format!("jasa pembuatan {t}"),
                    format!("layanan {t}"),
                    format!("bikin {t}"),
                    format!("jasa {t} profesional"),
                    format!("jasa {t} terpercaya"),
                    format!("jasa {t} custom"),
                    format!("jasa {t} online"),
                    format!("jasa {t} murah"),
                    format!("vendor {t}"),
                    format!("penyedia jasa {t}"),
                    format!("jasa {t} untuk usaha"),
                    format!("jasa {t} jakarta"),
                    format!("open order {t}"),
                ],
                vec![
                    format!("{en} services"),
                    format!("open for {en}"),
                    format!("freelance {en}"),
                    format!("hire me {en}"),
                    format!("{en} services available"),
                    format!("{en} expert"),
                    format!("{en} specialist"),
                    format!("{en} provider"),
                    format!("{en} consultant"),
                    format!("{en} for business"),
                    format!("{en} agency"),
                    format!("{en} custom"),
                    format!("{en} commission open"),
                    format!("do you need {en}"),
                    format!("{en} studio"),
                    format!("{en} professional"),
                ],
            ),
            "discussion" => (
                vec![
                    t.to_string(),
                    format!("diskusi {t}"),
                    format!("bahas {t}"),
                    format!("rekomendasi {t}"),
                    format!("tanya {t}"),
                    format!("pengalaman {t}"),
                    format!("tips {t}"),
                    format!("opini {t}"),
                    format!("review {t}"),
                    format!("sharing {t}"),
                    format!("cara {t}"),
                    format!("info {t}"),
                ],
                vec![
                    format!("{en} discussion"),
                    format!("recommendations for {en}"),
                    format!("{en} opinions"),
                    format!("tips for {en}"),
                    format!("{en} experience"),
                    format!("{en} review"),
                    format!("{en} advice"),
                    format!("thoughts on {en}"),
                    format!("{en} guide"),
                    format!("anyone recommend {en}"),
                    format!("{en} questions"),
                    format!("discussion about {en}"),
                ],
            ),
            _ => (
                vec![
                    format!("butuh {t}"),
                    format!("butuh jasa {t}"),
                    format!("cari jasa {t}"),
                    format!("cari {t}"),
                    format!("rekomendasi {t}"),
                    format!("mencari {t}"),
                    format!("butuh bantuan {t}"),
                    format!("butuh {t} custom"),
                    format!("butuh vendor {t}"),
                    format!("cari penyedia {t}"),
                    format!("butuh {t} profesional"),
                    format!("butuh {t} untuk usaha"),
                    format!("butuh {t} untuk bisnis"),
                    format!("ingin {t}"),
                ],
                vec![
                    format!("need {en}"),
                    format!("looking for {en}"),
                    format!("need a {en}"),
                    format!("{en} needed"),
                    format!("hire {en}"),
                    format!("recommendation for {en}"),
                    format!("anyone know {en}"),
                    format!("need {en} services"),
                    format!("looking for {en} services"),
                    format!("need help with {en}"),
                    format!("who can help with {en}"),
                    format!("need {en} expert"),
                    format!("need {en} for business"),
                    format!("looking for {en} provider"),
                ],
            ),
        }
    } else {
        match intent {
            "hiring" => (
                vec!["lowongan kerja".into(), "loker".into(), "dibutuhkan".into()],
                vec!["hiring".into(), "we are hiring".into(), "job opening".into()],
            ),
            "offering_service" => (
                vec!["jasa".into(), "terima order".into(), "open jasa".into()],
                vec!["open for work".into(), "freelance services".into()],
            ),
            "discussion" => (
                vec![cleaned_goal.chars().take(100).collect()],
                vec![cleaned_goal.chars().take(100).collect()],
            ),
            _ => (
                vec![cleaned_goal.chars().take(100).collect()],
                vec![cleaned_goal.chars().take(100).collect()],
            ),
        }
    };

    let selected = select_candidate_queries(
        &id_candidates,
        &en_candidates,
        language,
        max_q,
        is_likely_indonesian_goal(&cleaned_goal),
        rotation_seed,
    );
    let mut queries = clean_queries(&selected, max_q, &cleaned_keywords);
    if queries.is_empty() && !cleaned_goal.is_empty() {
        queries.push(cleaned_goal.chars().take(100).collect());
    }

    let mut include_keywords: Vec<String> = if is_web_topic {
        WEBSITE_INCLUDE_KEYWORDS
            .iter()
            .map(|value| value.to_string())
            .collect()
    } else {
        let mut terms = Vec::new();
        if !generic_topic.is_empty() {
            terms.push(generic_topic.clone());
            for word in generic_topic.split_whitespace() {
                if word.chars().count() >= 3 {
                    terms.push(word.to_string());
                }
            }
            if !english_topic.is_empty() {
                terms.push(english_topic.clone());
                for word in english_topic.split_whitespace() {
                    if word.chars().count() >= 3 {
                        terms.push(word.to_string());
                    }
                }
            }
            terms.extend(topic_synonyms(&generic_topic));
            if !english_topic.is_empty() {
                terms.extend(topic_synonyms(&english_topic));
            }
        }
        clean_keywords(&terms, 30)
    };
    for keyword in cleaned_keywords.iter().rev() {
        let lowered = keyword.to_lowercase();
        if !include_keywords.iter().any(|item| *item == lowered) {
            include_keywords.insert(0, lowered);
        }
    }

    let exclude_keywords: Vec<String> = if intent == "needs_service" {
        vec![
            "lowongan".into(),
            "loker".into(),
            "hiring".into(),
            "we are hiring".into(),
            "job opening".into(),
            "vacancy".into(),
            "rekrutmen".into(),
            "kirim cv".into(),
            "send your cv".into(),
            "join our team".into(),
        ]
    } else if intent == "offering_service" {
        vec!["lowongan".into(), "loker".into(), "hiring".into()]
    } else {
        vec![]
    };

    let summary = match intent {
        "hiring" => format!("Hiring posts related to {topic_label}."),
        "offering_service" => format!("Authors offering a service related to {topic_label}."),
        "discussion" => format!("Discussion posts about {topic_label}."),
        _ => format!("Authors who need a service related to {topic_label}."),
    };

    let plan = SearchPlan {
        summary,
        queries,
        criteria: SearchPlanCriteria {
            intents: vec![intent.to_string()],
            include_keywords,
            exclude_keywords,
            relevant_only: is_web_topic && intent == "needs_service",
        },
        source: "rules".to_string(),
    };
    apply_learned_preferences_to_plan(plan, preferences, max_queries, language)
}

fn infer_post_intent(item: &SearchResultItem) -> String {
    let Some(analysis) = &item.analysis else {
        return "other".to_string();
    };
    if let Some(post_intent) = &analysis.post_intent {
        if ["needs_service", "hiring", "offering_service", "discussion", "other"]
            .contains(&post_intent.as_str())
        {
            return post_intent.clone();
        }
    }
    let content = item.post.content.to_lowercase();
    if contains_any(&content, &["open for work", "open commission", "hire me", "terima jasa"]) {
        return "offering_service".to_string();
    }
    if contains_any(&content, &["lowongan", "loker", "hiring", "vacancy"]) {
        return "hiring".to_string();
    }
    match analysis.classification.as_str() {
        "Website Development Needed"
        | "Website Redesign Needed"
        | "E-commerce Website Needed"
        | "Web Application Needed"
        | "Looking for Web Developer" => "needs_service".to_string(),
        "General Business Discussion" => "discussion".to_string(),
        "Not Relevant" => {
            if analysis.is_relevant {
                "needs_service".to_string()
            } else {
                "other".to_string()
            }
        }
        _ => "needs_service".to_string(),
    }
}

fn matches_criteria_text(
    item: &SearchResultItem,
    analysis: &crate::models::LeadAnalysis,
    criteria: &SearchPlanCriteria,
) -> bool {
    let content = item.post.content.to_lowercase();
    if criteria
        .exclude_keywords
        .iter()
        .any(|keyword| content.contains(&keyword.to_lowercase()))
    {
        return false;
    }
    if criteria.include_keywords.is_empty() {
        return true;
    }
    let mut haystack_parts: Vec<String> = vec![item.post.content.clone()];
    haystack_parts.push(analysis.classification.clone());
    haystack_parts.push(analysis.intent.clone());
    haystack_parts.push(analysis.explanation.clone());
    if let Some(context) = &analysis.business_context {
        haystack_parts.push(context.clone());
    }
    if let Some(items) = analysis.requirements.as_array() {
        for value in items {
            if let Some(text) = value.as_str() {
                haystack_parts.push(text.to_string());
            }
        }
    }
    if let Some(items) = analysis.topics.as_array() {
        for value in items {
            if let Some(text) = value.as_str() {
                haystack_parts.push(text.to_string());
            }
        }
    }
    let haystack = haystack_parts.join(" ").to_lowercase();
    criteria
        .include_keywords
        .iter()
        .any(|keyword| haystack.contains(&keyword.to_lowercase()))
}

pub fn matches_search_item_criteria(item: &SearchResultItem, criteria: &SearchPlanCriteria) -> bool {
    if !is_plan_criteria_active(criteria) {
        return true;
    }
    let Some(analysis) = &item.analysis else {
        let status = if !item.analysis_status.is_empty() {
            item.analysis_status.as_str()
        } else if item.analysis_error.is_some() {
            "failed"
        } else {
            "pending"
        };
        return status != "skipped";
    };
    if criteria.relevant_only && !analysis.is_relevant {
        return false;
    }
    let wants_buyers = criteria.intents.iter().any(|intent| intent == "needs_service");
    if wants_buyers
        && criteria.relevant_only
        && crate::heuristic::detect_non_buyer_guard(&item.post.content).is_some()
    {
        return false;
    }
    if !criteria.intents.is_empty() {
        let intent = infer_post_intent(item);
        if !criteria.intents.iter().any(|wanted| *wanted == intent) {
            return false;
        }
    }
    matches_criteria_text(item, analysis, criteria)
}

pub fn filter_search_results_by_criteria(
    items: Vec<SearchResultItem>,
    criteria: &SearchPlanCriteria,
) -> Vec<SearchResultItem> {
    if !is_plan_criteria_active(criteria) {
        return items;
    }
    items
        .into_iter()
        .filter(|item| matches_search_item_criteria(item, criteria))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_general_indonesian_admin_job_goal() {
        let plan = plan_search_with_rules(
            "Bantu saya mencari lowongan kerja sebagai admin",
            &[],
            10,
            "all",
            None,
        );
        assert_eq!(plan.criteria.intents, vec!["hiring".to_string()]);
        assert!(!plan.criteria.relevant_only);
        assert!(plan.summary.to_lowercase().contains("admin"));
        assert!(plan.queries.iter().any(|q| q == "lowongan admin"));
        assert!(plan.queries.iter().any(|q| q == "loker admin"));
        assert!(plan.queries.iter().any(|q| q == "hiring admin"));
        assert!(plan.criteria.include_keywords.iter().any(|k| k == "admin"));
        assert!(!plan
            .queries
            .iter()
            .any(|q| q.to_lowercase().contains("web developer")));
    }

    #[test]
    fn plans_website_buyer_goal_with_relevant_only() {
        let plan = plan_search_with_rules(
            "Saya ingin mencari customer yang butuh website",
            &[],
            10,
            "all",
            None,
        );
        assert_eq!(plan.criteria.intents, vec!["needs_service".to_string()]);
        assert!(plan.criteria.relevant_only);
        assert!(plan.queries.iter().any(|q| q == "butuh website"));
        assert!(plan.queries.iter().any(|q| q == "need a website"));
    }

    #[test]
    fn plans_general_service_buyer_goal_without_website_terms() {
        let plan = plan_search_with_rules(
            "Cari orang yang butuh jasa desain logo",
            &[],
            6,
            "all",
            None,
        );
        assert_eq!(plan.criteria.intents, vec!["needs_service".to_string()]);
        assert!(!plan.criteria.relevant_only);
        assert!(plan.summary.to_lowercase().contains("desain logo"));
        assert!(plan.queries.iter().any(|q| q.contains("desain logo")));
        assert!(plan.queries.iter().any(|q| q.contains("logo design")));
    }

    #[test]
    fn ai_plan_pipeline_balances_languages_and_inventory_criteria() {
        let goal = "Saya butuh aplikasi inventory untuk toko";
        let keywords: Vec<String> = Vec::new();
        let rules_plan = plan_search_with_rules(goal, &keywords, 8, "all", None);
        let generic_queries: Vec<String> = rules_plan
            .queries
            .iter()
            .filter(|query| is_buyer_intent_query(query))
            .cloned()
            .collect();
        let raw = json!({
            "summary": "Mencari pembuat aplikasi inventory",
            "queries": ["need inventory app", "looking for inventory system"],
            "criteria": {
                "intents": ["needs_service"],
                "include_keywords": ["aplikasi"],
                "exclude_keywords": ["lowongan"],
                "relevant_only": true
            }
        });
        let plan = normalize_raw_search_plan(&raw, 8, &keywords, "all", &generic_queries)
            .expect("valid raw plan");
        let plan = balance_plan_languages(plan, &rules_plan, goal, 8, "all", &keywords);
        let plan = top_up_buyer_plan_queries(plan, &rules_plan, 8, "all");
        let plan = balance_plan_criteria_languages(plan, &rules_plan);
        let plan =
            ensure_inventory_buyer_queries(plan, &rules_plan, 8, "all", &keywords);
        let plan = ensure_inventory_criteria(plan, &rules_plan);
        assert_eq!(plan.source, "ai");
        assert!(!plan.queries.is_empty());
        assert!(plan.queries.len() <= 8);
        assert!(
            plan.queries.iter().any(|query| has_indonesian_query(query)),
            "mixed-language plan should include Indonesian phrasings"
        );
        assert!(
            plan.criteria
                .include_keywords
                .iter()
                .any(|keyword| keyword == "inventory" || keyword == "inventaris"),
            "inventory criteria should be restored"
        );
        assert!(normalize_raw_search_plan(
            &json!({ "queries": [] }),
            8,
            &keywords,
            "all",
            &generic_queries
        )
        .is_none());
    }
}
