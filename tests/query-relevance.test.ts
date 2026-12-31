import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  matchesQueryKeywords,
  scoreQueryRelevance,
} from "@/lib/connectors/query-terms";

describe("local query relevance", () => {
  it("requires each keyword phrase's meaningful terms instead of any pooled token", () => {
    const keywords = ["butuh aplikasi inventory", "need a web app"];
    assert.equal(
      matchesQueryKeywords("I downloaded this app and it is cool", keywords),
      false,
    );
    assert.equal(
      matchesQueryKeywords("Need a web app for my bakery", keywords),
      true,
    );
    assert.equal(
      matchesQueryKeywords("Butuh aplikasi inventory custom untuk toko", keywords),
      true,
    );
  });

  it("matches bilingual topic aliases without requiring exact spelling", () => {
    assert.equal(matchesQueryKeywords("Butuh situs untuk usaha", ["website"]), true);
    assert.equal(matchesQueryKeywords("Butuh sistem stok barang", ["sistem stok"]), true);
    assert.equal(matchesQueryKeywords("Butuh toko kue di Bandung", ["bakery bandung"]), true);
    assert.equal(matchesQueryKeywords("Saya suka makan kue", ["butuh website"]), false);
  });

  it("scores posts that satisfy more planned phrases higher", () => {
    const keywords = ["butuh website", "butuh aplikasi inventory"];
    const one = scoreQueryRelevance("Butuh website untuk toko kue", keywords);
    const many = scoreQueryRelevance(
      "Butuh website dan aplikasi inventory untuk toko kue",
      keywords,
    );
    assert.ok(one > 0);
    assert.ok(many > one);
  });

  it("keeps goal-only searches with no keywords unfiltered", () => {
    assert.equal(matchesQueryKeywords("Anything goes", []), true);
  });
});
