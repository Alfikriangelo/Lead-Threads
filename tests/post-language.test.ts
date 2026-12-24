import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchesPostLanguage, detectPostLanguage } from "@/lib/post-language";

const SCREENSHOT_WEBAPP_POST =
  "Halo temen2 app develope, untuk jadi aplikasi atau webapp ini kira2 butuh budget brpa ya ?? Please jangan kirim kelas pembuat aplikasi atau apapun itu, aku cuma butuh jasa yg bisa buat sesuai dengan contoh dan request yg aku minta";

const SCREENSHOT_STORE_POST =
  "Ada yang bisa bikinin website toko online (e-commerce) seperti gambar dibawah ini? Pengennya ada katalog varian + ukuran, opsi pembayaran, keranjang & checkout sendiri, plus pop-up promo/ulasan. Buat yang biasa ngerjain (agency/freelancer), boleh spill portofolio, estimasi waktu, dan range budget-nya di reply or dm ya. Terimakasih";

describe("post language detection", () => {
  it("detects Indonesian buyer posts with code-switching loanwords as Indonesian", () => {
    assert.equal(detectPostLanguage(SCREENSHOT_WEBAPP_POST), "id");
    assert.equal(detectPostLanguage(SCREENSHOT_STORE_POST), "id");
    assert.equal(
      detectPostLanguage("Butuh website untuk bisnis saya, ada rekomendasi?"),
      "id",
    );
    assert.equal(
      detectPostLanguage("Butuh jasa bikin website untuk usaha saya"),
      "id",
    );
  });

  it("detects English buyer posts as English", () => {
    assert.equal(
      detectPostLanguage(
        "We need a website for our new restaurant. Looking for a web developer.",
      ),
      "en",
    );
    assert.equal(
      detectPostLanguage(
        "Need a website with menu, booking, and online ordering for my cafe.",
      ),
      "en",
    );
    assert.equal(
      detectPostLanguage("I need a new website for my bakery business"),
      "en",
    );
  });

  it("reports short neutral posts as other and filters by language", () => {
    assert.equal(detectPostLanguage("Website developer"), "other");

    assert.equal(matchesPostLanguage(SCREENSHOT_WEBAPP_POST, "id"), true);
    assert.equal(matchesPostLanguage(SCREENSHOT_WEBAPP_POST, "en"), false);
    assert.equal(matchesPostLanguage(SCREENSHOT_WEBAPP_POST, "all"), true);
    assert.equal(matchesPostLanguage(SCREENSHOT_WEBAPP_POST, undefined), true);
    assert.equal(
      matchesPostLanguage("Looking for a web developer", "en"),
      true,
    );
    assert.equal(matchesPostLanguage("Website developer", "en"), false);
  });
});
