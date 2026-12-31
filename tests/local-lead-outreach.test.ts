import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LocalBusinessLeadRecord } from "@/lib/domain";
import {
  LOCAL_LEAD_COFFEE_DEMO_URL,
  LOCAL_LEAD_DEMO_URL,
  LOCAL_LEAD_MAKEUP_DEMO_URL,
  buildLocalLeadOutreachMessage,
  buildLocalLeadWhatsAppUrl,
  buildWhatsAppUrl,
  getLocalLeadDemoUrl,
  getLocalLeadGreeting,
  isUsableGeneratedLocalLeadOutreachMessage,
  normalizeGeneratedLocalLeadOutreachMessage,
  normalizeLocalLeadOutreachWording,
  normalizeWhatsAppPhone,
} from "@/lib/local-lead-outreach";
import { PORTFOLIO_URL } from "@/lib/site";

function lead(
  overrides: Partial<LocalBusinessLeadRecord> = {},
): LocalBusinessLeadRecord {
  return {
    id: "lead-1",
    userId: "user-1",
    placeId: "place-1",
    name: "Indri MakeUp Artist",
    category: "Makeup artist",
    address: "Jl. Contoh No. 1, Jakarta Selatan, DKI Jakarta 12190, Indonesia",
    phone: "0812-3456-7890",
    websiteUrl: null,
    websiteStatus: "NO_WEBSITE",
    googleMapsUrl: "https://maps.google.com/?cid=1",
    latitude: -6.2,
    longitude: 106.8,
    rating: 4.9,
    reviewCount: 50,
    businessStatus: "OPERATIONAL",
    source: "google_places",
    confidence: "high",
    contacted: false,
    contactedAt: null,
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    ...overrides,
  };
}

describe("local lead WhatsApp outreach helpers", () => {
  it("normalizes Indonesian phone numbers to wa.me digits", () => {
    assert.equal(normalizeWhatsAppPhone("0812-3456-7890"), "6281234567890");
    assert.equal(
      normalizeWhatsAppPhone("+62 812 3456 7890"),
      "6281234567890",
    );
    assert.equal(normalizeWhatsAppPhone("812 3456 7890"), "6281234567890");
    assert.equal(
      normalizeWhatsAppPhone("+1 415 555 2671"),
      "14155552671",
    );
    assert.equal(normalizeWhatsAppPhone("123"), null);
    assert.equal(normalizeWhatsAppPhone(null), null);
  });

  it("builds an encoded wa.me link", () => {
    const url = buildWhatsAppUrl("0812-3456-7890", "Halo kak 😊");
    assert.equal(
      url,
      `https://wa.me/6281234567890?text=${encodeURIComponent("Halo kak 😊")}`,
    );
    assert.equal(buildWhatsAppUrl("123", "Halo"), null);
  });

  it("picks an Indonesian time-of-day greeting", () => {
    assert.equal(
      getLocalLeadGreeting(new Date("2026-12-31T01:00:00Z")),
      "selamat pagi",
    );
    assert.equal(
      getLocalLeadGreeting(new Date("2026-12-31T05:00:00Z")),
      "selamat siang",
    );
    assert.equal(
      getLocalLeadGreeting(new Date("2026-12-31T10:00:00Z")),
      "selamat sore",
    );
    assert.equal(
      getLocalLeadGreeting(new Date("2026-12-31T12:00:00Z")),
      "selamat malam",
    );
  });

  it("leaves the WhatsApp link without prefilled text before a suggestion exists", () => {
    const href = buildLocalLeadWhatsAppUrl(lead(), { message: null });
    assert.equal(href, "https://wa.me/6281234567890");
    assert.equal(href?.includes("?text="), false);
  });

  it("personalizes the makeup artist outreach message and WhatsApp link", () => {
    const message = buildLocalLeadOutreachMessage(lead(), {
      now: new Date("2026-12-31T05:00:00Z"),
    });
    assert.match(message, /^Halo kak, selamat siang! 😊/);
    assert.match(
      message,
      /Saya mendapatkan kontak Indri MakeUp Artist Jakarta Selatan dari Google Maps\./,
    );
    assert.match(message, /portfolio hasil makeup/);
    assert.match(message, /jadwal booking, data pelanggan, layanan, dan pembayaran/);
    assert.ok(message.includes(LOCAL_LEAD_MAKEUP_DEMO_URL));
    assert.ok(!message.includes(LOCAL_LEAD_DEMO_URL));
    assert.ok(message.includes(PORTFOLIO_URL));

    const url = buildLocalLeadWhatsAppUrl(lead(), {
      now: new Date("2026-12-31T05:00:00Z"),
    });
    assert.ok(url?.startsWith("https://wa.me/6281234567890?text="));
    assert.ok(url?.includes(encodeURIComponent("Indri MakeUp Artist")));
  });

  it("uses a neutral greeting and does not duplicate a city already in the name", () => {
    const message = buildLocalLeadOutreachMessage(
      lead({ name: "Indri MakeUp Artist Jakarta Selatan" }),
      { greeting: null },
    );
    assert.match(message, /^Halo kak! 😊/);
    assert.match(
      message,
      /Saya mendapatkan kontak Indri MakeUp Artist Jakarta Selatan dari Google Maps\./,
    );
    assert.doesNotMatch(message, /Jakarta Selatan Jakarta Selatan/);
  });

  it("normalizes AI messages, strips unknown links, and appends missing links", () => {
    const normalized = normalizeGeneratedLocalLeadOutreachMessage(
      "  Halo kak, selamat siang! 😊\n\n" +
        "Saya Fikri, menemukan bisnis ini di Google Maps. Promo di https://example.com/promo\n\n" +
        "Demo: http://larasari.vercel.app\n\n" +
        `Demo lagi: ${LOCAL_LEAD_DEMO_URL}`,
    );
    assert.ok(normalized.includes(LOCAL_LEAD_DEMO_URL));
    assert.equal(normalized.split(LOCAL_LEAD_DEMO_URL).length - 1, 1);
    assert.ok(normalized.includes(PORTFOLIO_URL));
    assert.equal(normalized.split(PORTFOLIO_URL).length - 1, 1);
    assert.ok(!normalized.includes("example.com"));
    assert.ok(!normalized.includes("http://larasari.vercel.app\n"));
  });

  it("replaces kedai kopi with coffee shop in generated wording", () => {
    assert.equal(
      normalizeLocalLeadOutreachWording(
        "Saya tertarik dengan konsep kedai kopi Anda. Kedai Kopi ini cocok.",
      ),
      "Saya tertarik dengan konsep coffee shop Anda. Coffee shop ini cocok.",
    );
    const normalized = normalizeGeneratedLocalLeadOutreachMessage(
      "Halo kak! Saya Fikri, dapat kontak dari Google Maps. Untuk kedai kopi ini, saya buatkan website.",
      LOCAL_LEAD_COFFEE_DEMO_URL,
    );
    assert.ok(normalized.includes("Untuk coffee shop ini"));
    assert.equal(/kedai\s+kopi/i.test(normalized), false);
  });

  it("replaces a wrong demo link with the category-specific demo", () => {
    const normalized = normalizeGeneratedLocalLeadOutreachMessage(
      `Halo kak! Saya Fikri, dapat kontak dari Google Maps.\n\nDemo: ${LOCAL_LEAD_DEMO_URL}\nPortfolio: ${PORTFOLIO_URL}`,
      LOCAL_LEAD_COFFEE_DEMO_URL,
    );
    assert.equal(normalized.split(LOCAL_LEAD_COFFEE_DEMO_URL).length - 1, 1);
    assert.ok(normalized.includes(PORTFOLIO_URL));
    assert.ok(!normalized.includes(LOCAL_LEAD_DEMO_URL));
  });

  it("appends both links when the model omitted them", () => {
    const normalized = normalizeGeneratedLocalLeadOutreachMessage(
      "Halo kak! Saya Fikri, dapat kontak dari Google Maps.",
    );
    assert.ok(normalized.includes(LOCAL_LEAD_DEMO_URL));
    assert.ok(normalized.includes(PORTFOLIO_URL));
    assert.ok(normalized.indexOf(LOCAL_LEAD_DEMO_URL) < normalized.indexOf(PORTFOLIO_URL));
  });

  it("validates AI output usability", () => {
    const good =
      "Halo kak, selamat siang! 😊\n\n" +
      "Perkenalkan, saya Fikri. Saya mendapatkan kontak bisnis ini dari Google Maps dan ingin menawarkan pembuatan website yang cocok untuk usaha kakak.\n\n" +
      `Demo: ${LOCAL_LEAD_DEMO_URL}\nPortfolio: ${PORTFOLIO_URL}`;
    assert.equal(isUsableGeneratedLocalLeadOutreachMessage(good), true);
    assert.equal(
      isUsableGeneratedLocalLeadOutreachMessage(
        good.replace("Fikri", "seseorang"),
      ),
      false,
    );
    assert.equal(
      isUsableGeneratedLocalLeadOutreachMessage(good.replace(LOCAL_LEAD_DEMO_URL, "")),
      false,
    );
  });

  it("tailors a different category and handles existing websites", () => {
    const message = buildLocalLeadOutreachMessage(
      lead({
        name: "Kopi Braga",
        category: "Coffee shop",
        address: "Jl. Braga No. 1, Bandung, Jawa Barat 40111, Indonesia",
        websiteStatus: "HAS_WEBSITE",
      }),
      { now: new Date("2026-12-31T05:00:00Z") },
    );
    assert.match(message, /Kopi Braga Bandung/);
    assert.match(message, /pengembangan atau perbaikan website/);
    assert.match(message, /menu, galeri suasana/);
    assert.match(message, /jadwal reservasi/);
    assert.ok(message.includes(LOCAL_LEAD_COFFEE_DEMO_URL));
    assert.equal(
      getLocalLeadDemoUrl({
        name: "Kopi Braga",
        category: "Coffee shop",
      }),
      LOCAL_LEAD_COFFEE_DEMO_URL,
    );
    assert.equal(
      getLocalLeadDemoUrl({
        name: "Indri MakeUp Artist",
        category: "Makeup artist",
      }),
      LOCAL_LEAD_MAKEUP_DEMO_URL,
    );
  });
});
