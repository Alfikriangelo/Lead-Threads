/**
 * Pure helpers for turning a saved Google Maps lead into a WhatsApp-ready
 * outreach link and a tailored Indonesian message.
 */

import type { LocalBusinessLeadRecord } from "@/lib/domain";
import { PORTFOLIO_URL } from "@/lib/site";

export const LOCAL_LEAD_DEMO_URL = "https://larasari.vercel.app/";
export const LOCAL_LEAD_MAKEUP_DEMO_URL =
  "https://larasari-makeup.vercel.app/";
export const LOCAL_LEAD_COFFEE_DEMO_URL = "https://seduhcoffee.vercel.app/";
export const LOCAL_LEAD_OUTREACH_MAX_CHARS = 1800;

const PORTFOLIO_LINK_PATTERN =
  /https?:\/\/(?:www\.)?alfikriportfolio\.vercel\.app\/?/gi;
const ANY_URL_PATTERN = /https?:\/\/[^\s<>()"']+/gi;

const INDONESIAN_PROVINCES = new Set([
  "aceh",
  "bali",
  "banten",
  "bengkulu",
  "dki jakarta",
  "daerah khusus ibukota jakarta",
  "di yogyakarta",
  "daerah istimewa yogyakarta",
  "gorontalo",
  "jambi",
  "jawa barat",
  "jawa tengah",
  "jawa timur",
  "kalimantan barat",
  "kalimantan tengah",
  "kalimantan selatan",
  "kalimantan timur",
  "kalimantan utara",
  "kepulauan bangka belitung",
  "kepulauan riau",
  "lampung",
  "maluku",
  "maluku utara",
  "nusa tenggara barat",
  "nusa tenggara timur",
  "papua",
  "papua barat",
  "papua barat daya",
  "papua pegunungan",
  "papua selatan",
  "papua tengah",
  "riau",
  "sulawesi barat",
  "sulawesi selatan",
  "sulawesi tengah",
  "sulawesi tenggara",
  "sulawesi utara",
  "sumatera barat",
  "sumatera selatan",
  "sumatera utara",
]);

type OutreachProfile = {
  website: string;
  admin: string;
  demoUrl: string;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function urlPatternFor(url: string): RegExp {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return new RegExp(`https?:\\/\\/(?:www\\.)?${escapeRegExp(host)}\\/?`, "gi");
}

function resolveOutreachProfile(
  lead: Pick<LocalBusinessLeadRecord, "name" | "category">,
): OutreachProfile {
  const haystack = `${lead.name} ${lead.category ?? ""}`.toLowerCase();

  if (
    /(makeup|make up|mua|bridal|salon|barber|spa|nail|kecantikan|beauty|skincare|hair|rambut|fotografer|fotografi|photo|studio foto|wedding|pernikahan)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan portfolio hasil makeup, galeri klien, pilihan paket dan layanan, serta memudahkan calon pelanggan melakukan booking secara online",
      admin:
        "mengelola jadwal booking, data pelanggan, layanan, dan pembayaran",
      demoUrl: LOCAL_LEAD_MAKEUP_DEMO_URL,
    };
  }

  if (
    /(coffee|cafe|kafe|resto|restoran|rumah makan|bakery|kue|cake|catering|kuliner|warung|food|minuman|beverage)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan menu, galeri suasana, lokasi, dan memudahkan pelanggan memesan atau reservasi secara online",
      admin:
        "mengelola menu, pesanan, jadwal reservasi, stok bahan, dan laporan penjualan",
      demoUrl: LOCAL_LEAD_COFFEE_DEMO_URL,
    };
  }

  if (
    /(dental|dokter|klinik|kesehatan|fisioterapi|apotek|psikolog|bidan|rumah sakit|medical|medis)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan profil tenaga medis, daftar layanan, jadwal praktik, dan memudahkan pasien membuat janji temu secara online",
      admin:
        "mengelola jadwal praktik, data pasien, rekam kunjungan, dan pengingat jadwal",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  if (
    /(properti|real estate|agen properti|konstruksi|kontraktor|interior|arsitek|developer)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan daftar properti atau portfolio proyek, galeri foto, spesifikasi, dan formulir konsultasi calon pelanggan",
      admin:
        "mengelola listing properti, data calon pembeli, jadwal survei, dan status penawaran",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  if (
    /(bengkel|automotive|otomotif|motor|mobil|car wash|cuci mobil|rental|servis|service)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan layanan, paket perawatan, galeri hasil pengerjaan, dan formulir booking servis online",
      admin:
        "mengelola jadwal servis, data kendaraan pelanggan, riwayat pengerjaan, dan pembayaran",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  if (
    /(toko|store|shop|fashion|boutique|butik|baju|pakaian|handmade|furniture|mebel|elektronik|aksesoris|katalog)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan katalog produk, foto produk, harga, dan memudahkan pelanggan melakukan pemesanan secara online",
      admin:
        "mengelola produk, stok, pesanan, data pelanggan, dan laporan penjualan",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  if (
    /(sekolah|kursus|bimbel|les|pendidikan|akademi|pelatihan|training)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan profil lembaga, daftar program, jadwal kelas, galeri kegiatan, dan formulir pendaftaran online",
      admin:
        "mengelola data siswa, jadwal kelas, pembayaran, dan pengumuman",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  if (
    /(travel|tour|wisata|hotel|villa|penginapan|glamping|resort|homestay)/.test(
      haystack,
    )
  ) {
    return {
      website:
        "menampilkan paket wisata atau kamar, galeri foto, harga, dan memudahkan tamu melakukan reservasi online",
      admin:
        "mengelola ketersediaan kamar atau paket, data tamu, jadwal, dan pembayaran",
      demoUrl: LOCAL_LEAD_DEMO_URL,
    };
  }

  return {
    website:
      "menampilkan profil bisnis, daftar layanan atau produk, galeri, testimoni pelanggan, serta memudahkan calon pelanggan menghubungi kakak secara online",
    admin:
      "mengelola data pelanggan, layanan atau produk, jadwal, dan pembayaran",
    demoUrl: LOCAL_LEAD_DEMO_URL,
  };
}

/** Picks the most relevant existing demo website for this business type. */
export function getLocalLeadDemoUrl(
  lead: Pick<LocalBusinessLeadRecord, "name" | "category">,
): string {
  return resolveOutreachProfile(lead).demoUrl;
}

export function extractLocalLeadCity(address: string | null): string | null {
  if (!address) return null;
  const parts = address
    .split(",")
    .map((part) =>
      part
        .replace(/\b\d{5}\b/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .filter((part) => !/^indonesia$/i.test(part));

  if (parts.length === 0) return null;
  let candidate = parts[parts.length - 1];
  if (
    INDONESIAN_PROVINCES.has(candidate.toLowerCase()) &&
    parts.length > 1
  ) {
    candidate = parts[parts.length - 2];
  }
  const city = candidate.replace(/^(kota|kabupaten)\s+/i, "").trim();
  return city || null;
}

export function normalizeWhatsAppPhone(
  phone: string | null | undefined,
): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith("62")) return digits;
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  if (digits.startsWith("8")) return `62${digits}`;
  return digits;
}

export function buildWhatsAppUrl(
  phone: string | null | undefined,
  message?: string,
): string | null {
  const number = normalizeWhatsAppPhone(phone);
  if (!number) return null;
  const base = `https://wa.me/${number}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

export function getLocalLeadGreeting(date = new Date()): string {
  const hour =
    Number(
      new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        hour12: false,
        timeZone: "Asia/Jakarta",
      }).format(date),
    ) % 24;
  if (hour < 11) return "selamat pagi";
  if (hour < 15) return "selamat siang";
  if (hour < 18) return "selamat sore";
  return "selamat malam";
}

export type LocalLeadOutreachMessageOptions = {
  now?: Date;
  /** Override the time-of-day greeting; pass null for no time greeting. */
  greeting?: string | null;
};

export function buildLocalLeadOutreachMessage(
  lead: Pick<
    LocalBusinessLeadRecord,
    "name" | "category" | "address" | "websiteStatus"
  >,
  options: LocalLeadOutreachMessageOptions = {},
): string {
  const profile = resolveOutreachProfile(lead);
  const city = extractLocalLeadCity(lead.address);
  const name = lead.name.trim();
  const businessLabel =
    city && !name.toLowerCase().includes(city.toLowerCase())
      ? `${name} ${city}`
      : name;
  const greeting =
    options.greeting === undefined
      ? getLocalLeadGreeting(options.now)
      : options.greeting;
  const opening = greeting ? `Halo kak, ${greeting}! 😊` : "Halo kak! 😊";
  const offer =
    lead.websiteStatus === "HAS_WEBSITE"
      ? `Saya ingin menawarkan pengembangan atau perbaikan website yang sudah ada agar bisa ${profile.website}.`
      : `Saya ingin menawarkan pembuatan website untuk ${profile.website}.`;

  return [
    opening,
    "",
    `Perkenalkan, saya Fikri. Saya mendapatkan kontak ${businessLabel} dari Google Maps.`,
    "",
    `Saya menyediakan jasa pembuatan website dan pengembangan sistem custom. ${offer}`,
    "",
    `Selain itu, saya juga bisa mengembangkan halaman admin untuk ${profile.admin}. Saya juga terbuka untuk mengembangkan sistem atau fitur lainnya sesuai kebutuhan operasional bisnis kakak.`,
    "",
    "Sebagai gambaran, berikut demo website yang pernah saya buat:",
    profile.demoUrl,
    "",
    "Portfolio:",
    PORTFOLIO_URL,
    "",
    "Jika kakak tertarik, saya dengan senang hati bisa mengirimkan video demo dan berdiskusi lebih lanjut. Terima kasih banyak kak! 🙏",
  ].join("\n");
}

export function buildLocalLeadWhatsAppUrl(
  lead: Pick<LocalBusinessLeadRecord, "name" | "category" | "address" | "phone" | "websiteStatus">,
  options: LocalLeadOutreachMessageOptions & {
    /** Pass null to open WhatsApp without prefilled text; omit for the template. */
    message?: string | null;
  } = {},
): string | null {
  const message =
    options.message === undefined
      ? buildLocalLeadOutreachMessage(lead, {
          now: options.now,
          greeting: options.greeting,
        })
      : options.message;
  return buildWhatsAppUrl(lead.phone, message ?? undefined);
}

function keepFirstLinkOnce(message: string, link: string): string {
  const first = message.indexOf(link);
  if (first === -1) return message;
  const before = message.slice(0, first + link.length);
  const after = message.slice(first + link.length).split(link).join("");
  return `${before}${after}`;
}

/**
 * Normalizes an LLM-written outreach message before it is shown or sent to
 * WhatsApp: canonicalizes our two links, drops unknown links, and guarantees
 * both demo and portfolio links are present exactly once.
 */
export function normalizeGeneratedLocalLeadOutreachMessage(
  raw: string,
  demoUrl: string = LOCAL_LEAD_DEMO_URL,
): string {
  let message = normalizeLocalLeadOutreachWording(raw)
    .replace(/\r\n?/g, "\n")
    .replace(urlPatternFor(demoUrl), demoUrl)
    .replace(PORTFOLIO_LINK_PATTERN, PORTFOLIO_URL)
    .replace(ANY_URL_PATTERN, (url) =>
      url === demoUrl || url === PORTFOLIO_URL ? url : "",
    )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  message = keepFirstLinkOnce(message, demoUrl);
  message = keepFirstLinkOnce(message, PORTFOLIO_URL);

  const missing: string[] = [];
  if (!message.includes(demoUrl)) {
    missing.push(`Demo website:\n${demoUrl}`);
  }
  if (!message.includes(PORTFOLIO_URL)) {
    missing.push(`Portfolio:\n${PORTFOLIO_URL}`);
  }
  if (missing.length > 0) {
    message = [message, ...missing].filter(Boolean).join("\n\n");
  }
  return message.trim();
}

/** Enforces preferred Indonesian outreach wording. */
export function normalizeLocalLeadOutreachWording(message: string): string {
  return message.replace(/\bkedai\s+kopi\b/gi, (match) =>
    match[0] === match[0].toUpperCase()
      ? "Coffee shop"
      : "coffee shop",
  );
}

/** Rejects unusable model output so the caller can use the template fallback. */
export function isUsableGeneratedLocalLeadOutreachMessage(
  message: string,
  demoUrl: string = LOCAL_LEAD_DEMO_URL,
): boolean {
  const textWithoutLinks = message.replace(ANY_URL_PATTERN, " ").toLowerCase();
  return (
    message.length >= 120 &&
    message.length <= LOCAL_LEAD_OUTREACH_MAX_CHARS + 400 &&
    /\bfikri\b/.test(textWithoutLinks) &&
    textWithoutLinks.includes("google maps") &&
    message.includes(demoUrl) &&
    message.includes(PORTFOLIO_URL)
  );
}
