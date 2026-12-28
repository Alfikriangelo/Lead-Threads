import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateHeuristicReply } from "@/lib/ai/heuristic";
import { ensurePortfolioLink, hasPortfolioLink } from "@/lib/ai/reply-text";
import { normalizeAiAnalysis, rawAiAnalysisSchema } from "@/lib/ai/schema";
import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import {
  replySendSchema,
  replyUpdateSchema,
} from "@/lib/validation";

function validRawAnalysis(overrides: Record<string, unknown> = {}) {
  return {
    is_relevant: true,
    category: "Website Development Needed",
    post_intent: "needs_service",
    topics: ["website"],
    intent: "Needs a new business website",
    business_context: "A local bakery",
    requirements: ["Menu page"],
    intent_score: 80,
    relevance_score: 85,
    specificity_score: 70,
    opportunity_score: 75,
    explanation: "The author asks for help building a website.",
    suggested_reply: "Halo, siap bantu buat website-nya.",
    ...overrides,
  };
}

describe("portfolio link normalization", () => {
  it("keeps the canonical portfolio URL exactly once", () => {
    assert.equal(PORTFOLIO_URL, "https://alfikriportfolio.vercel.app/");
    const result = ensurePortfolioLink(
      "Halo, siap bantu. Cek https://www.alfikriportfolio.vercel.app dan https://alfikriportfolio.vercel.app",
    );
    assert.equal(
      result,
      `Halo, siap bantu. Cek ${PORTFOLIO_URL} dan`,
    );
    assert.equal(result.split(PORTFOLIO_URL).length - 1, 1);
  });

  it("appends the link when missing and preserves short drafts", () => {
    assert.equal(
      ensurePortfolioLink("Halo, siap bantu buat website-nya."),
      `Halo, siap bantu buat website-nya.\n${PORTFOLIO_URL}`,
    );
    assert.equal(ensurePortfolioLink(""), PORTFOLIO_URL);
    assert.equal(ensurePortfolioLink(PORTFOLIO_URL), PORTFOLIO_URL);
  });

  it("truncates the body first so the link survives under 500 characters", () => {
    const long = `Halo, ${"siap bantu website ".repeat(60)}`;
    const result = ensurePortfolioLink(long);
    assert.ok(result.length <= THREADS_REPLY_MAX_CHARS);
    assert.equal(hasPortfolioLink(result), true);
    assert.ok(result.endsWith(`\n${PORTFOLIO_URL}`));
    assert.ok(result.includes("…"));
  });

  it("normalizes and bounds AI analysis suggested replies", () => {
    const raw = rawAiAnalysisSchema.parse(
      validRawAnalysis({
        suggested_reply: "Halo, siap bantu buat website-nya. https://alfikriportfolio.vercel.app",
      }),
    );
    const normalized = normalizeAiAnalysis(raw);
    assert.ok(normalized.suggestedReply);
    assert.ok(normalized.suggestedReply.length <= THREADS_REPLY_MAX_CHARS);
    assert.ok(normalized.suggestedReply.endsWith(PORTFOLIO_URL));
    assert.equal(
      normalized.suggestedReply.split(PORTFOLIO_URL).length - 1,
      1,
    );
  });
});

describe("natural heuristic reply drafts", () => {
  it("drafts Indonesian and English replies in the preferred style with free demo offer and portfolio link", () => {
    const indonesian = generateHeuristicReply({
      category: "Website Development Needed",
      input: {
        content: "Butuh jasa pembuatan website untuk toko kue rumahan.",
        authorIdentifier: "dapur.melati",
      },
    });
    assert.match(
      indonesian,
      /^Halo kak @dapur\.melati! Kebetulan saya bisa bantu develop website/,
    );
    assert.ok(
      indonesian.includes(
        "Saya bisa bantu buatkan free demo dulu sesuai kebutuhan bisnis kakak.",
      ),
    );
    assert.ok(indonesian.includes("boleh DM ya kak"));
    assert.ok(indonesian.includes("😊"));
    assert.ok(indonesian.endsWith(`Portfolio: ${PORTFOLIO_URL}`));
    assert.ok(indonesian.length <= THREADS_REPLY_MAX_CHARS);

    const english = generateHeuristicReply({
      category: "Website Redesign Needed",
      input: {
        content: "Our company website feels slow and hard to update.",
        authorIdentifier: "shopowner",
      },
    });
    assert.match(english, /^Hi @shopowner! I can help redesign/);
    assert.ok(english.includes("free demo"));
    assert.ok(english.includes("DM me"));
    assert.ok(english.endsWith(`Portfolio: ${PORTFOLIO_URL}`));
    assert.ok(english.length <= THREADS_REPLY_MAX_CHARS);
  });

  it("tailors business-app replies to stated features without stock labels for POS or booking", () => {
    const inventory = generateHeuristicReply({
      category: "Web Application Needed",
      input: {
        content:
          "Butuh aplikasi inventory custom: stok masuk keluar, stok real-time, SKU, scan barcode, batch PO, multi-user, multi-harga.",
        authorIdentifier: "toko.abc",
      },
    });
    assert.match(
      inventory,
      /^Halo kak @toko\.abc! Kebetulan saya bisa bantu develop aplikasi inventory custom dengan fitur /,
    );
    for (const feature of [
      "stok masuk/keluar",
      "stok real-time",
      "SKU",
      "scan barcode",
      "batch PO",
      "multi-user",
      "multi-harga",
    ]) {
      assert.ok(inventory.includes(feature), `expected ${feature}`);
    }
    assert.equal(inventory.split(PORTFOLIO_URL).length - 1, 1);
    assert.ok(inventory.endsWith(`Portfolio: ${PORTFOLIO_URL}`));
    assert.ok(inventory.length <= THREADS_REPLY_MAX_CHARS);

    const pos = generateHeuristicReply({
      category: "Web Application Needed",
      input: {
        content: "Butuh aplikasi kasir dengan laporan dan multi-user.",
        authorIdentifier: "warung.abc",
      },
    });
    assert.ok(pos.includes("aplikasi kasir/POS custom"));
    assert.ok(pos.includes("laporan & rekap"));
    assert.ok(pos.includes("kasir/POS"));
    assert.ok(!/inventory/i.test(pos));

    const booking = generateHeuristicReply({
      category: "Web Application Needed",
      input: {
        content: "Butuh aplikasi booking dengan jadwal dan pembayaran QRIS.",
        authorIdentifier: "klinik.abc",
      },
    });
    assert.ok(booking.includes("sistem booking custom"));
    assert.ok(booking.includes("pembayaran/QRIS"));
    assert.ok(!/inventory|stok/i.test(booking));
  });

  it("mirrors the F&B POS QRIS/cash example style for matching posts", () => {
    const reply = generateHeuristicReply({
      category: "Web Application Needed",
      input: {
        content:
          "Butuh aplikasi POS untuk cafe F&B saya, metode pembayaran QRIS dan cash dipisah, integrasi QRIS eksternal juga bisa.",
      },
    });
    assert.match(
      reply,
      /^Halo kak! Kebetulan saya bisa bantu develop aplikasi POS khusus F&B dengan metode pembayaran terpisah antara QRIS dan cash\./,
    );
    assert.ok(
      reply.includes(
        "Untuk QRIS eksternal juga bisa kita diskusikan integrasinya, jadi transaksi tetap tercatat otomatis di sistem.",
      ),
    );
    assert.ok(
      reply.includes(
        "Saya bisa bantu buatkan free demo dulu sesuai kebutuhan bisnis kakak. Kalau tertarik, boleh DM ya kak, kita ngobrol santai dulu 😊",
      ),
    );
    assert.ok(reply.endsWith(`\nPortfolio: ${PORTFOLIO_URL}`));
    assert.equal(reply.split(PORTFOLIO_URL).length - 1, 1);
    assert.ok(reply.length <= THREADS_REPLY_MAX_CHARS);
  });
});

describe("reply validation limits", () => {
  it("caps saved and sent replies at the 500-character Threads limit", () => {
    const ok = "a".repeat(THREADS_REPLY_MAX_CHARS);
    const tooLong = "a".repeat(THREADS_REPLY_MAX_CHARS + 1);
    assert.equal(replyUpdateSchema.safeParse({ content: ok }).success, true);
    assert.equal(replyUpdateSchema.safeParse({ content: tooLong }).success, false);
    assert.equal(replySendSchema.safeParse({ content: ok }).success, true);
    assert.equal(replySendSchema.safeParse({ content: tooLong }).success, false);
    assert.equal(replySendSchema.safeParse({ content: "   " }).success, false);
  });
});
