import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { generateLocalLeadOutreach, type LocalLeadOutreachLead } from "@/lib/ai";
import { resetGroqKeyHealth } from "@/lib/ai/key-health";
import {
  LOCAL_LEAD_COFFEE_DEMO_URL,
  LOCAL_LEAD_DEMO_URL,
  LOCAL_LEAD_MAKEUP_DEMO_URL,
} from "@/lib/local-lead-outreach";
import { PORTFOLIO_URL } from "@/lib/site";

const originalGroqKey = process.env.GROQ_API_KEY;
const originalGroqKeys = process.env.GROQ_API_KEYS;
const originalFallback = process.env.AI_FALLBACK_HEURISTIC_ON_429;

beforeEach(() => {
  process.env.GROQ_API_KEY = "test-key";
  delete process.env.GROQ_API_KEYS;
  delete process.env.AI_FALLBACK_HEURISTIC_ON_429;
  resetGroqKeyHealth();
});

afterEach(() => {
  if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = originalGroqKey;
  if (originalGroqKeys === undefined) delete process.env.GROQ_API_KEYS;
  else process.env.GROQ_API_KEYS = originalGroqKeys;
  if (originalFallback === undefined) delete process.env.AI_FALLBACK_HEURISTIC_ON_429;
  else process.env.AI_FALLBACK_HEURISTIC_ON_429 = originalFallback;
  resetGroqKeyHealth();
});

const makeupLead: LocalLeadOutreachLead = {
  name: "Indri MakeUp Artist",
  category: "Makeup artist",
  address: "Jl. Contoh No. 1, Jakarta Selatan, DKI Jakarta 12190, Indonesia",
  websiteUrl: null,
  websiteStatus: "NO_WEBSITE",
  rating: 4.9,
  reviewCount: 50,
  businessStatus: "OPERATIONAL",
};

describe("local lead AI outreach message", () => {
  it("sends Google Maps business data to the LLM and returns its message", async () => {
    let systemPrompt = "";
    let userPrompt = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      systemPrompt = body.messages[0].content;
      userPrompt = body.messages[1].content;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  message:
                    "Halo kak, selamat siang! 😊\n\n" +
                    "Perkenalkan, saya Fikri. Saya mendapatkan kontak Indri MakeUp Artist di Jakarta Selatan dari Google Maps. Saya lihat bisnis kakak bergerak di bidang makeup artist dengan rating 4.9 dari 50 ulasan.\n\n" +
                    "Saya menyediakan jasa pembuatan website dan sistem custom. Untuk makeup artist, website bisa menampilkan portfolio, paket layanan, dan booking online, serta halaman admin untuk mengelola jadwal dan pelanggan.\n\n" +
                    `Demo: ${LOCAL_LEAD_MAKEUP_DEMO_URL}\nPortfolio: ${PORTFOLIO_URL}\n\n` +
                    "Kalau kakak tertarik, saya bisa kirim video demo dan kita diskusikan lebih lanjut. Terima kasih kak! 🙏",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await generateLocalLeadOutreach(makeupLead, {
      now: new Date("2026-12-31T05:00:00Z"),
      groqDeps: { fetchImpl, timeoutMs: 2000, rateLimiter: null },
    });

    assert.equal(result.source, "ai");
    assert.match(result.modelProvider, /^groq:/);
    assert.match(systemPrompt, /WhatsApp outreach message in Indonesian/);
    assert.match(systemPrompt, /Never invent facts/);
    assert.match(systemPrompt, /Never write "kedai kopi"/);
    assert.match(userPrompt, /\[BUSINESS_DATA_START\]/);
    assert.match(userPrompt, /"name": "Indri MakeUp Artist"/);
    assert.match(userPrompt, /"category": "Makeup artist"/);
    assert.match(userPrompt, /"rating": 4.9/);
    assert.match(userPrompt, /"reviewCount": 50/);
    assert.match(userPrompt, /"address": "Jl\. Contoh No\. 1/);
    assert.match(userPrompt, /Current WIB time-of-day greeting: selamat siang/);
    assert.match(userPrompt, new RegExp(`Demo URL: ${LOCAL_LEAD_MAKEUP_DEMO_URL}`));
    assert.match(userPrompt, new RegExp(`Portfolio URL: ${PORTFOLIO_URL}`));
    assert.ok(result.message.includes(LOCAL_LEAD_MAKEUP_DEMO_URL));
    assert.ok(result.message.includes(PORTFOLIO_URL));
    assert.match(result.message, /Indri MakeUp Artist/);
  });

  it("falls back to the deterministic template when AI output is unusable", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  message:
                    "Halo kak! Ini pesan yang tidak menyebut siapa pengirimnya dan tanpa data bisnis.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await generateLocalLeadOutreach(makeupLead, {
      now: new Date("2026-12-31T05:00:00Z"),
      groqDeps: { fetchImpl, timeoutMs: 2000, rateLimiter: null },
    });

    assert.equal(result.source, "template");
    assert.equal(result.modelProvider, "template");
    assert.match(result.message, /^Halo kak, selamat siang! 😊/);
    assert.match(result.message, /Fikri/);
    assert.ok(result.message.includes(LOCAL_LEAD_MAKEUP_DEMO_URL));
    assert.ok(result.message.includes(PORTFOLIO_URL));
  });

  it("falls back to the template immediately on provider rate limits", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ error: { message: "rate limited" } }),
        { status: 429, headers: { "Retry-After": "120" } },
      );
    };

    const result = await generateLocalLeadOutreach(makeupLead, {
      now: new Date("2026-12-31T05:00:00Z"),
      groqDeps: {
        fetchImpl,
        timeoutMs: 2000,
        rateLimiter: null,
        sleep: async () => {
          throw new Error("should not sleep");
        },
      },
    });

    assert.ok(calls >= 1);
    assert.equal(result.source, "template");
    assert.match(result.message, /Indri MakeUp Artist/);
  });

  it("sends the coffee-shop demo URL and replaces a stale default link", async () => {
    let userPrompt = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      userPrompt = body.messages[1].content;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  message:
                    "Halo kak, selamat siang! 😊\n\n" +
                    "Perkenalkan, saya Fikri. Saya mendapatkan kontak Kopi Braga di Bandung dari Google Maps.\n\n" +
                    "Saya menyediakan jasa pembuatan website untuk kedai kopi ini, mulai dari menu, galeri suasana, hingga sistem pemesanan dan admin.\n\n" +
                    `Demo: ${LOCAL_LEAD_DEMO_URL}\nPortfolio: ${PORTFOLIO_URL}\n\n` +
                    "Kalau kakak tertarik, saya bisa kirim video demo dan kita diskusikan lebih lanjut. Terima kasih kak! 🙏",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await generateLocalLeadOutreach(
      {
        ...makeupLead,
        name: "Kopi Braga",
        category: "Coffee shop",
      },
      {
        now: new Date("2026-12-31T05:00:00Z"),
        groqDeps: { fetchImpl, timeoutMs: 2000, rateLimiter: null },
      },
    );

    assert.match(userPrompt, new RegExp(`Demo URL: ${LOCAL_LEAD_COFFEE_DEMO_URL}`));
    assert.equal(result.source, "ai");
    assert.ok(result.message.includes("coffee shop ini"));
    assert.equal(/kedai\s+kopi/i.test(result.message), false);
    assert.ok(result.message.includes(LOCAL_LEAD_COFFEE_DEMO_URL));
    assert.ok(!result.message.includes(LOCAL_LEAD_DEMO_URL));
    assert.ok(result.message.includes(PORTFOLIO_URL));
  });
});
