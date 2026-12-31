import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { ApiError } from "@/lib/api";
import {
  GOOGLE_PLACES_FIELD_MASK,
  GOOGLE_PLACES_TEXT_SEARCH_URL,
  buildGooglePlacesRequestBody,
  buildPlacesTextQuery,
  classifyWebsiteUrl,
  isPointInViewport,
  normalizeLocalLeadQuery,
  parseGooglePlacesResponse,
  viewportWithinArea,
  websiteStatusMatchesFilter,
} from "@/lib/google-places";
import {
  listContactedLocalLeadsForUser,
  searchLocalBusinessLeadsForUser,
  updateLocalLeadContactedForUser,
  type SearchLocalLeadsOptions,
} from "@/lib/services/local-leads";
import { DemoStore } from "@/lib/store/demo-store";
import type { LocalLeadUpsertInput } from "@/lib/domain";
import {
  localLeadContactedSchema,
  localLeadSearchSchema,
} from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-local-leads-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

function googlePlace(overrides: Record<string, unknown> = {}) {
  return {
    id: "ChIJ-place-a",
    displayName: { text: "Kopi A", languageCode: "id" },
    formattedAddress: "Jl. Braga No. 1, Bandung",
    nationalPhoneNumber: "(022) 1234567",
    websiteUri: "https://instagram.com/kopia",
    googleMapsUri: "https://maps.google.com/?cid=111",
    location: { latitude: -6.9175, longitude: 107.6191 },
    primaryType: "coffee_shop",
    primaryTypeDisplayName: { text: "Coffee shop", languageCode: "id" },
    rating: 4.7,
    userRatingCount: 123,
    businessStatus: "OPERATIONAL",
    ...overrides,
  };
}

function placeInput(
  placeId: string,
  overrides: Partial<LocalLeadUpsertInput> = {},
): LocalLeadUpsertInput {
  return {
    placeId,
    name: `Lead ${placeId}`,
    category: "Coffee shop",
    address: "Jl. Braga No. 1, Bandung",
    phone: "0221234567",
    websiteUrl: null,
    websiteStatus: "NO_WEBSITE",
    googleMapsUrl: `https://maps.google.com/?cid=${placeId}`,
    latitude: -6.9175,
    longitude: 107.6191,
    rating: 4.6,
    reviewCount: 40,
    businessStatus: "OPERATIONAL",
    source: "google_places",
    confidence: "high",
    ...overrides,
  };
}

function searchInput(
  overrides: Partial<ReturnType<typeof localLeadSearchSchema.parse>> = {},
) {
  return {
    ...localLeadSearchSchema.parse({
      query: "coffee shop",
      location: "Bandung",
    }),
    ...overrides,
  };
}

describe("Google Places local lead helpers", () => {
  it("classifies missing, social, and real websites", () => {
    assert.equal(classifyWebsiteUrl(null), "NO_WEBSITE");
    assert.equal(classifyWebsiteUrl(""), "NO_WEBSITE");
    assert.equal(classifyWebsiteUrl("javascript:alert(1)"), "NO_WEBSITE");
    assert.equal(
      classifyWebsiteUrl("https://instagram.com/kopi"),
      "SOCIAL_ONLY",
    );
    assert.equal(
      classifyWebsiteUrl("https://m.facebook.com/kopi"),
      "SOCIAL_ONLY",
    );
    assert.equal(
      classifyWebsiteUrl("https://www.threads.net/@kopi"),
      "SOCIAL_ONLY",
    );
    assert.equal(classifyWebsiteUrl("https://linktr.ee/kopi"), "SOCIAL_ONLY");
    assert.equal(
      classifyWebsiteUrl("https://www.kopibandung.com/menu"),
      "HAS_WEBSITE",
    );
  });

  it("matches website status filters", () => {
    assert.equal(websiteStatusMatchesFilter("NO_WEBSITE", "all"), true);
    assert.equal(websiteStatusMatchesFilter("HAS_WEBSITE", "all"), true);
    assert.equal(
      websiteStatusMatchesFilter("NO_WEBSITE", "no_website"),
      true,
    );
    assert.equal(
      websiteStatusMatchesFilter("SOCIAL_ONLY", "no_website"),
      false,
    );
    assert.equal(
      websiteStatusMatchesFilter("SOCIAL_ONLY", "no_real_website"),
      true,
    );
    assert.equal(
      websiteStatusMatchesFilter("HAS_WEBSITE", "no_real_website"),
      false,
    );
    assert.equal(
      websiteStatusMatchesFilter("HAS_WEBSITE", "has_website"),
      true,
    );
    assert.equal(
      websiteStatusMatchesFilter("NO_WEBSITE", "has_website"),
      false,
    );
  });

  it("builds a combined text query without duplicating the location", () => {
    assert.equal(buildPlacesTextQuery("coffee shop", ""), "coffee shop");
    assert.equal(
      buildPlacesTextQuery("  coffee   shop ", " Bandung "),
      "coffee shop in Bandung",
    );
    assert.equal(
      buildPlacesTextQuery("coffee shop in Bandung", "Bandung"),
      "coffee shop in Bandung",
    );
  });

  it("scopes map-pan searches to the viewport rectangle", () => {
    const bounds = {
      north: -6.85,
      south: -6.95,
      east: 107.65,
      west: 107.55,
    };
    const body = buildGooglePlacesRequestBody("coffee shop", "Bandung", bounds);
    assert.equal(body.textQuery, "coffee shop");
    assert.equal(body.rankPreference, "DISTANCE");
    assert.deepEqual(body.locationRestriction, {
      rectangle: {
        low: { latitude: -6.95, longitude: 107.55 },
        high: { latitude: -6.85, longitude: 107.65 },
      },
    });
    assert.equal(isPointInViewport(-6.9, 107.6, bounds), true);
    assert.equal(isPointInViewport(-6.85, 107.55, bounds), true);
    assert.equal(isPointInViewport(-6.8, 107.6, bounds), false);
    assert.equal(isPointInViewport(null, 107.6, bounds), false);
    assert.equal(viewportWithinArea(bounds, bounds), true);
    assert.equal(
      viewportWithinArea(
        { north: -6.88, south: -6.92, east: 107.62, west: 107.58 },
        bounds,
      ),
      true,
    );
    assert.equal(
      viewportWithinArea(
        { north: -6.8, south: -6.9, east: 107.62, west: 107.58 },
        bounds,
      ),
      false,
    );
    assert.equal(normalizeLocalLeadQuery("  Coffee   SHOP "), "coffee shop");
  });

  it("parses places into safe local lead fields and deduplicates ids", () => {
    const parsed = parseGooglePlacesResponse({
      places: [
        googlePlace(),
        googlePlace({
          id: "ChIJ-place-b",
          displayName: { text: "Kopi B" },
          formattedAddress: "Jl. Dago No. 2, Bandung",
          nationalPhoneNumber: undefined,
          internationalPhoneNumber: "+62 22 7654321",
          websiteUri: undefined,
          googleMapsUri: undefined,
          primaryType: "cafe",
          primaryTypeDisplayName: undefined,
          rating: undefined,
          userRatingCount: undefined,
        }),
        googlePlace(),
        googlePlace({ id: "missing-name", displayName: {} }),
      ],
    });

    assert.equal(parsed.length, 2);
    const [first, second] = parsed;
    assert.equal(first.placeId, "ChIJ-place-a");
    assert.equal(first.name, "Kopi A");
    assert.equal(first.category, "Coffee shop");
    assert.equal(first.phone, "(022) 1234567");
    assert.equal(first.websiteStatus, "SOCIAL_ONLY");
    assert.equal(first.websiteUrl, "https://instagram.com/kopia");
    assert.equal(first.rating, 4.7);
    assert.equal(first.reviewCount, 123);
    assert.equal(first.source, "google_places");
    assert.equal(first.confidence, "high");

    assert.equal(second.placeId, "ChIJ-place-b");
    assert.equal(second.phone, "+62 22 7654321");
    assert.equal(second.websiteUrl, null);
    assert.equal(second.websiteStatus, "NO_WEBSITE");
    assert.equal(
      second.googleMapsUrl,
      "https://www.google.com/maps/place/?q=place_id:ChIJ-place-b",
    );
    assert.equal(second.category, "cafe");
    assert.equal(second.rating, null);
    assert.equal(second.reviewCount, null);
    assert.equal(second.confidence, "high");
  });

  it("handles empty and malformed Google responses", () => {
    assert.deepEqual(parseGooglePlacesResponse({}), []);
    assert.deepEqual(parseGooglePlacesResponse({ places: [] }), []);
    assert.throws(() => parseGooglePlacesResponse(null));
    assert.throws(() => parseGooglePlacesResponse({ places: "nope" }));
  });

  it("requests the fields needed for lead discovery", () => {
    for (const field of [
      "places.displayName",
      "places.formattedAddress",
      "places.nationalPhoneNumber",
      "places.websiteUri",
      "places.googleMapsUri",
      "places.location",
      "places.primaryTypeDisplayName",
      "places.rating",
      "places.userRatingCount",
      "places.businessStatus",
    ]) {
      assert.ok(GOOGLE_PLACES_FIELD_MASK.includes(field));
    }
  });
});

describe("local lead search validation", () => {
  it("normalizes whitespace and applies safe defaults", () => {
    const parsed = localLeadSearchSchema.parse({
      query: "  coffee   shop ",
      location: " Bandung  Raya ",
    });
    assert.equal(parsed.query, "coffee shop");
    assert.equal(parsed.location, "Bandung Raya");
    assert.equal(parsed.websiteFilter, "all");
    assert.equal(parsed.requirePhone, false);
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.bounds, undefined);
  });

  it("accepts valid map bounds and rejects inverted bounds", () => {
    const bounds = {
      north: -6.85,
      south: -6.95,
      east: 107.65,
      west: 107.55,
    };
    const parsed = localLeadSearchSchema.parse({
      query: "coffee shop",
      bounds,
    });
    assert.deepEqual(parsed.bounds, bounds);
    assert.equal(
      localLeadSearchSchema.safeParse({
        query: "coffee shop",
        bounds: { ...bounds, north: bounds.south, south: bounds.north },
      }).success,
      false,
    );
    assert.equal(
      localLeadSearchSchema.safeParse({
        query: "coffee shop",
        bounds: { ...bounds, east: 200 },
      }).success,
      false,
    );
  });

  it("rejects too-short queries, unknown keys, and oversized limits", () => {
    assert.equal(localLeadSearchSchema.safeParse({ query: "x" }).success, false);
    assert.equal(
      localLeadSearchSchema.safeParse({ query: "coffee shop", extra: true })
        .success,
      false,
    );
    assert.equal(
      localLeadSearchSchema.safeParse({ query: "coffee shop", limit: 21 })
        .success,
      false,
    );
    assert.equal(
      localLeadSearchSchema.safeParse({
        query: "coffee shop",
        websiteFilter: "nope",
      }).success,
      false,
    );
  });
});

describe("local lead persistence and search service", () => {
  it("keeps DemoStore local leads owner-scoped and deduplicated", async () => {
    const store = new DemoStore();
    await store.deleteWorkspaceData("user-local-a");
    await store.deleteWorkspaceData("user-local-b");

    const [a1] = await store.upsertLocalLeads("user-local-a", [
      placeInput("place-a"),
    ]);
    const [b1] = await store.upsertLocalLeads("user-local-b", [
      placeInput("place-a", { name: "Other user's lead" }),
    ]);
    assert.notEqual(a1.id, b1.id);
    assert.equal((await store.listLocalLeads("user-local-a")).length, 1);
    assert.equal((await store.listLocalLeads("user-local-b")).length, 1);

    const [a1Again] = await store.upsertLocalLeads("user-local-a", [
      placeInput("place-a", { name: "Updated lead" }),
    ]);
    assert.equal(a1Again.id, a1.id);
    assert.equal(a1Again.name, "Updated lead");
    assert.equal((await store.listLocalLeads("user-local-a")).length, 1);

    assert.equal(await store.deleteLocalLead("user-local-b", a1.id), false);
    assert.equal((await store.listLocalLeads("user-local-a")).length, 1);
    assert.equal(await store.deleteLocalLead("user-local-a", a1.id), true);
    assert.equal((await store.listLocalLeads("user-local-a")).length, 0);

    const area = await store.recordLocalLeadSearchArea("user-local-a", {
      query: "  Coffee   SHOP ",
      websiteFilter: "all",
      requirePhone: false,
      bounds: { north: -6.85, south: -6.95, east: 107.65, west: 107.55 },
    });
    assert.equal(area.query, "coffee shop");
    assert.equal((await store.listLocalLeadSearchAreas("user-local-a")).length, 1);
    assert.equal((await store.listLocalLeadSearchAreas("user-local-b")).length, 0);

    await store.upsertLocalLeads("user-local-a", [placeInput("place-a")]);
    await store.deleteWorkspaceData("user-local-a");
    assert.equal((await store.listLocalLeads("user-local-a")).length, 0);
    assert.equal((await store.listLocalLeadSearchAreas("user-local-a")).length, 0);
    assert.equal((await store.listLocalLeads("user-local-b")).length, 1);
    await store.deleteWorkspaceData("user-local-b");
  });

  it("tracks contacted local leads, keeps state on upsert, and isolates owners", async () => {
    const store = new DemoStore();
    const userId = "user-contacted";
    const otherUserId = "user-contacted-other";
    await store.deleteWorkspaceData(userId);
    await store.deleteWorkspaceData(otherUserId);

    const [created] = await store.upsertLocalLeads(userId, [
      placeInput("place-contact-a"),
    ]);
    assert.equal(created.contacted, false);
    assert.equal(created.contactedAt, null);
    assert.equal((await store.listContactedLocalLeads(userId)).length, 0);

    const marked = await updateLocalLeadContactedForUser(
      userId,
      created.id,
      true,
    );
    assert.equal(marked.contacted, true);
    assert.ok(marked.contactedAt);
    assert.equal(
      await store.updateLocalLeadContacted(otherUserId, created.id, true),
      null,
    );
    await assert.rejects(
      () => updateLocalLeadContactedForUser(otherUserId, created.id, true),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "NOT_FOUND" &&
        error.status === 404,
    );

    assert.deepEqual(
      (await listContactedLocalLeadsForUser(userId)).map((lead) => lead.id),
      [created.id],
    );
    assert.equal((await store.listContactedLocalLeads(otherUserId)).length, 0);

    // Re-running Google Places discovery updates provider fields but must
    // preserve the owner's contacted state.
    const [upserted] = await store.upsertLocalLeads(userId, [
      placeInput("place-contact-a", { name: "Renamed place" }),
    ]);
    assert.equal(upserted.id, created.id);
    assert.equal(upserted.name, "Renamed place");
    assert.equal(upserted.contacted, true);
    assert.equal(upserted.contactedAt, marked.contactedAt);

    const parsed = localLeadContactedSchema.parse({ contacted: false });
    assert.equal(parsed.contacted, false);
    assert.equal(
      localLeadContactedSchema.safeParse({ contacted: "yes" }).success,
      false,
    );
    assert.equal(localLeadContactedSchema.safeParse({}).success, false);
    assert.equal(
      localLeadContactedSchema.safeParse({ contacted: true, extra: 1 })
        .success,
      false,
    );

    const unmarked = await updateLocalLeadContactedForUser(
      userId,
      created.id,
      false,
    );
    assert.equal(unmarked.contacted, false);
    assert.equal(unmarked.contactedAt, null);
    assert.equal((await store.listContactedLocalLeads(userId)).length, 0);
    assert.equal((await listContactedLocalLeadsForUser(userId)).length, 0);

    await store.updateLocalLeadContacted(userId, created.id, true);
    await store.deleteLocalLead(userId, created.id);
    assert.equal((await store.listContactedLocalLeads(userId)).length, 0);
    await store.deleteWorkspaceData(userId);
    await store.deleteWorkspaceData(otherUserId);
  });

  it("filters Google results, saves them, and dedupes repeat searches", async () => {
    const store = new DemoStore();
    await store.deleteWorkspaceData("user-search-a");
    await store.deleteWorkspaceData("user-search-b");

    const fetchImpl: typeof fetch = async (input, init) => {
      assert.equal(String(input), GOOGLE_PLACES_TEXT_SEARCH_URL);
      assert.equal(init?.method, "POST");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("X-Goog-Api-Key"), "test-key");
      assert.ok(headers.get("X-Goog-FieldMask")?.includes("places.websiteUri"));
      const body = JSON.parse(String(init?.body)) as {
        textQuery: string;
        pageSize: number;
        languageCode: string;
      };
      assert.equal(body.textQuery, "coffee shop in Bandung");
      assert.equal(body.pageSize, 20);
      assert.equal(body.languageCode, "id");
      return new Response(
        JSON.stringify({
          places: [
            googlePlace({
              id: "place-no-site",
              displayName: { text: "Kopi Tanpa Website" },
              websiteUri: undefined,
            }),
            googlePlace({
              id: "place-social",
              displayName: { text: "Kopi Sosmed" },
              nationalPhoneNumber: undefined,
              websiteUri: "https://instagram.com/kopisosmed",
            }),
            googlePlace({
              id: "place-real-site",
              displayName: { text: "Kopi Punya Website" },
              websiteUri: "https://kopipunya.com",
            }),
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const options: SearchLocalLeadsOptions = {
      store,
      fetchImpl,
      apiKey: "test-key",
    };
    const first = await searchLocalBusinessLeadsForUser(
      "user-search-a",
      searchInput({ websiteFilter: "no_real_website" }),
      options,
    );
    assert.equal(first.stats.fetchedCount, 3);
    assert.equal(first.stats.matchedCount, 2);
    assert.deepEqual(first.matchedPlaceIds, ["place-no-site", "place-social"]);
    assert.equal(first.leads.length, 2);
    assert.deepEqual(
      first.leads.map((lead) => lead.placeId).sort(),
      ["place-no-site", "place-social"],
    );
    assert.equal(
      first.leads.find((lead) => lead.placeId === "place-social")
        ?.websiteStatus,
      "SOCIAL_ONLY",
    );
    assert.equal((await store.listLocalLeads("user-search-b")).length, 0);

    const firstIds = new Map(first.leads.map((lead) => [lead.placeId, lead.id]));
    const second = await searchLocalBusinessLeadsForUser(
      "user-search-a",
      searchInput({ websiteFilter: "no_real_website", requirePhone: true }),
      options,
    );
    assert.equal(second.stats.matchedCount, 1);
    assert.deepEqual(second.matchedPlaceIds, ["place-no-site"]);
    assert.equal(second.leads.length, 1);
    assert.equal(second.leads[0]?.placeId, "place-no-site");
    assert.equal(second.leads[0]?.id, firstIds.get("place-no-site"));
    assert.equal((await store.listLocalLeads("user-search-a")).length, 2);

    await store.deleteWorkspaceData("user-search-a");
  });

  it("fetches a new map view even when an old saved lead is inside it", async () => {
    const store = new DemoStore();
    const userId = "user-viewport-new";
    await store.deleteWorkspaceData(userId);

    await store.upsertLocalLeads(userId, [
      placeInput("place-saved", {
        latitude: -6.9175,
        longitude: 107.6191,
      }),
    ]);

    const nearby = localLeadSearchSchema.parse({
      query: "coffee shop",
      websiteFilter: "all",
      bounds: { north: -6.85, south: -6.98, east: 107.68, west: 107.58 },
    });
    let fetchCalls = 0;
    const fetched = await searchLocalBusinessLeadsForUser(userId, nearby, {
      store,
      apiKey: "test-key",
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            places: [
              googlePlace({
                id: "place-new-in-view",
                location: { latitude: -6.9, longitude: 107.6 },
              }),
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    assert.equal(fetchCalls, 1);
    assert.equal(fetched.stats.skipped, undefined);
    assert.equal(fetched.stats.matchedCount, 1);
    assert.deepEqual(fetched.matchedPlaceIds, ["place-new-in-view"]);
    assert.equal(fetched.leads.length, 1);
    assert.equal(fetched.leads[0]?.placeId, "place-new-in-view");
    assert.equal((await store.listLocalLeads(userId)).length, 2);
    assert.equal((await store.listLocalLeadSearchAreas(userId)).length, 1);

    await store.deleteWorkspaceData(userId);
  });

  it("skips Google when revisiting a fetched map area until the query changes", async () => {
    const store = new DemoStore();
    const userId = "user-viewport-cache";
    await store.deleteWorkspaceData(userId);

    const bounds = {
      north: -6.2,
      south: -6.3,
      east: 106.9,
      west: 106.8,
    };
    const firstInput = localLeadSearchSchema.parse({
      query: "coffee shop",
      websiteFilter: "all",
      bounds,
    });
    let fetchCalls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      fetchCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        locationRestriction?: {
          rectangle: {
            low: { latitude: number; longitude: number };
            high: { latitude: number; longitude: number };
          };
        };
      };
      assert.ok(body.locationRestriction);
      return new Response(
        JSON.stringify({
          places: [
            googlePlace({
              id: `place-${fetchCalls}`,
              location:
                fetchCalls === 2
                  ? { latitude: -6.15, longitude: 106.85 }
                  : { latitude: -6.25, longitude: 106.85 },
            }),
            googlePlace({
              id: `place-outside-${fetchCalls}`,
              displayName: { text: `Luar ${fetchCalls}` },
              location: { latitude: -6.9175, longitude: 107.6191 },
            }),
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const options: SearchLocalLeadsOptions = {
      store,
      apiKey: "test-key",
      fetchImpl,
    };

    const first = await searchLocalBusinessLeadsForUser(
      userId,
      firstInput,
      options,
    );
    assert.equal(fetchCalls, 1);
    assert.equal(first.stats.matchedCount, 1);
    assert.deepEqual(first.matchedPlaceIds, ["place-1"]);
    assert.equal((await store.listLocalLeadSearchAreas(userId)).length, 1);

    const repeated = await searchLocalBusinessLeadsForUser(
      userId,
      firstInput,
      options,
    );
    assert.equal(fetchCalls, 1);
    assert.equal(repeated.stats.skipped, true);
    assert.equal(repeated.stats.skipReason, "already_fetched");
    assert.equal(repeated.stats.savedInAreaCount, 1);
    assert.deepEqual(repeated.matchedPlaceIds, ["place-1"]);

    const subset = await searchLocalBusinessLeadsForUser(
      userId,
      localLeadSearchSchema.parse({
        query: "  Coffee   SHOP ",
        websiteFilter: "all",
        bounds: { north: -6.22, south: -6.28, east: 106.88, west: 106.82 },
      }),
      options,
    );
    assert.equal(fetchCalls, 1);
    assert.equal(subset.stats.skipped, true);

    const panned = await searchLocalBusinessLeadsForUser(
      userId,
      localLeadSearchSchema.parse({
        query: "coffee shop",
        websiteFilter: "all",
        bounds: { north: -6.1, south: -6.2, east: 106.9, west: 106.8 },
      }),
      options,
    );
    assert.equal(fetchCalls, 2);
    assert.equal(panned.stats.skipped, undefined);
    assert.deepEqual(panned.matchedPlaceIds, ["place-2"]);

    const newQuery = await searchLocalBusinessLeadsForUser(
      userId,
      localLeadSearchSchema.parse({
        query: "salon",
        websiteFilter: "all",
        bounds,
      }),
      options,
    );
    assert.equal(fetchCalls, 3);
    assert.equal(newQuery.stats.skipped, undefined);
    assert.equal((await store.listLocalLeadSearchAreas(userId)).length, 3);

    await store.deleteWorkspaceData(userId);
  });

  it("maps missing keys and Google errors to safe API errors", async () => {
    const store = new DemoStore();
    const originalKey = process.env.GOOGLE_MAPS_API;
    delete process.env.GOOGLE_MAPS_API;
    try {
      await assert.rejects(
        () =>
          searchLocalBusinessLeadsForUser("user-errors", searchInput(), {
            store,
          }),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "GOOGLE_MAPS_NOT_CONFIGURED" &&
          error.status === 503,
      );
    } finally {
      if (originalKey === undefined) delete process.env.GOOGLE_MAPS_API;
      else process.env.GOOGLE_MAPS_API = originalKey;
    }

    await assert.rejects(
      () =>
        searchLocalBusinessLeadsForUser("user-errors", searchInput(), {
          store,
          apiKey: "test-key",
          fetchImpl: async () => new Response("{}", { status: 403 }),
        }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "GOOGLE_MAPS_UNAVAILABLE" &&
        error.status === 503,
    );

    await assert.rejects(
      () =>
        searchLocalBusinessLeadsForUser("user-errors", searchInput(), {
          store,
          apiKey: "test-key",
          fetchImpl: async () => new Response("{}", { status: 429 }),
        }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "RATE_LIMITED" &&
        error.status === 429,
    );

    await assert.rejects(
      () =>
        searchLocalBusinessLeadsForUser("user-errors", searchInput(), {
          store,
          apiKey: "test-key",
          fetchImpl: async () => {
            throw new TypeError("network down");
          },
        }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "GOOGLE_MAPS_PROVIDER_ERROR" &&
        error.status === 502,
    );
  });
});
