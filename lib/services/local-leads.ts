import "server-only";
import { ApiError } from "@/lib/api";
import { getGoogleMapsApiKey, isEngineMode } from "@/lib/env";
import {
  GOOGLE_PLACES_FIELD_MASK,
  GOOGLE_PLACES_TEXT_SEARCH_URL,
  buildGooglePlacesRequestBody,
  isPointInViewport,
  normalizeLocalLeadQuery,
  parseGooglePlacesResponse,
  viewportWithinArea,
  websiteStatusMatchesFilter,
} from "@/lib/google-places";
import type {
  LocalBusinessLeadRecord,
  LocalLeadSearchAreaRecord,
  LocalLeadUpsertInput,
} from "@/lib/domain";
import { getStore, type DataStore } from "@/lib/store";
import { buildLocalLeadPage } from "@/lib/local-leads-list";
import type {
  LocalLeadListQuery,
  LocalLeadPageResult,
} from "@/lib/store/types";
import type {
  LocalLeadListQueryInput,
  LocalLeadSearchInput,
} from "@/lib/validation";
import { isNotFoundApiError, engineData } from "@/lib/engine-api";

const GOOGLE_MAPS_TIMEOUT_MS = 20_000;

export type LocalLeadSearchResult = {
  /** Leads discovered by this specific search or map view, never the full saved library. */
  leads: LocalBusinessLeadRecord[];
  /** Place ids that matched this search's filters and were saved/updated. */
  matchedPlaceIds: string[];
  stats: {
    fetchedCount: number;
    matchedCount: number;
    /** True when this viewport/query was fetched before, so Google was skipped. */
    skipped?: boolean;
    skipReason?: "already_fetched";
    savedInAreaCount?: number;
  };
};

export type SearchLocalLeadsOptions = {
  store?: DataStore;
  fetchImpl?: typeof fetch;
  /** Test injection only; routes always read GOOGLE_MAPS_API on the server. */
  apiKey?: string;
};

function googleMapsHttpError(status: number): ApiError {
  if (status === 400) {
    return new ApiError(
      "INVALID_SEARCH_REQUEST",
      "Google Maps rejected the search. Try a simpler category and location.",
      400,
    );
  }
  if (status === 401 || status === 403) {
    return new ApiError(
      "GOOGLE_MAPS_UNAVAILABLE",
      "Google Maps is not authorized on this server. Check that Places API (New) is enabled and billing is active for GOOGLE_MAPS_API.",
      503,
    );
  }
  if (status === 429) {
    return new ApiError(
      "RATE_LIMITED",
      "Google Maps rate limit reached. Wait a moment and try again.",
      429,
    );
  }
  return new ApiError(
    "GOOGLE_MAPS_PROVIDER_ERROR",
    "Google Maps is temporarily unavailable. Please try again shortly.",
    502,
  );
}

export async function searchLocalBusinessLeadsForUser(
  userId: string,
  input: LocalLeadSearchInput,
  options: SearchLocalLeadsOptions = {},
): Promise<LocalLeadSearchResult> {
  if (isEngineMode() && !options.store) {
    return engineData<LocalLeadSearchResult>("/api/local-leads/search", {
      method: "POST",
      body: input,
    });
  }
  const store = options.store ?? (await getStore());
  const viewport = input.bounds;
  const queryKey = normalizeLocalLeadQuery(input.query);

  // Map-pan discovery is cached per query, filters, and viewport. A pan back
  // inside a previously fetched rectangle returns saved leads without a new
  // Google request; a new area still fetches even if it contains old markers.
  if (viewport) {
    let areas: LocalLeadSearchAreaRecord[] = [];
    try {
      areas = await store.listLocalLeadSearchAreas(userId);
    } catch {
      // Area cache is optional until its migration is applied; keep searching.
    }
    const alreadyFetched = areas.some(
      (area) =>
        normalizeLocalLeadQuery(area.query) === queryKey &&
        area.websiteFilter === input.websiteFilter &&
        area.requirePhone === input.requirePhone &&
        viewportWithinArea(viewport, area.bounds),
    );
    if (alreadyFetched) {
      const existing = await store.listLocalLeads(userId);
      const savedInArea = existing.filter(
        (lead) =>
          isPointInViewport(lead.latitude, lead.longitude, viewport) &&
          websiteStatusMatchesFilter(lead.websiteStatus, input.websiteFilter) &&
          (!input.requirePhone || Boolean(lead.phone)),
      );
      return {
        leads: savedInArea,
        matchedPlaceIds: savedInArea.map((lead) => lead.placeId),
        stats: {
          fetchedCount: 0,
          matchedCount: 0,
          skipped: true,
          skipReason: "already_fetched",
          savedInAreaCount: savedInArea.length,
        },
      };
    }
  }

  const apiKey = options.apiKey ?? getGoogleMapsApiKey();
  if (!apiKey) {
    throw new ApiError(
      "GOOGLE_MAPS_NOT_CONFIGURED",
      "Google Maps discovery is not configured on this server. Add GOOGLE_MAPS_API with Places API (New) enabled.",
      503,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(GOOGLE_PLACES_TEXT_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": GOOGLE_PLACES_FIELD_MASK,
      },
      body: JSON.stringify(
        buildGooglePlacesRequestBody(input.query, input.location, viewport),
      ),
      signal: AbortSignal.timeout(GOOGLE_MAPS_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new ApiError(
        "GOOGLE_MAPS_TIMEOUT",
        "Google Maps took too long to respond. Please try again.",
        504,
      );
    }
    throw new ApiError(
      "GOOGLE_MAPS_PROVIDER_ERROR",
      "Could not reach Google Maps. Please try again shortly.",
      502,
    );
  }

  if (!response.ok) {
    throw googleMapsHttpError(response.status);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(
      "GOOGLE_MAPS_PROVIDER_ERROR",
      "Google Maps returned an unexpected response.",
      502,
    );
  }

  let places: LocalLeadUpsertInput[];
  try {
    places = parseGooglePlacesResponse(payload);
  } catch {
    throw new ApiError(
      "GOOGLE_MAPS_PROVIDER_ERROR",
      "Google Maps returned an unexpected response.",
      502,
    );
  }

  const limit = Math.max(1, Math.min(20, Math.floor(input.limit)));
  const matched = places
    .filter(
      (place) =>
        (!viewport ||
          isPointInViewport(place.latitude, place.longitude, viewport)) &&
        websiteStatusMatchesFilter(place.websiteStatus, input.websiteFilter) &&
        (!input.requirePhone || Boolean(place.phone)),
    )
    .slice(0, limit);

  const saved =
    matched.length > 0 ? await store.upsertLocalLeads(userId, matched) : [];
  if (viewport) {
    try {
      await store.recordLocalLeadSearchArea(userId, {
        query: queryKey,
        websiteFilter: input.websiteFilter,
        requirePhone: input.requirePhone,
        bounds: viewport,
      });
    } catch {
      // Area cache is best-effort; the matched leads are already saved.
    }
  }
  return {
    leads: saved,
    matchedPlaceIds: saved.map((lead) => lead.placeId),
    stats: {
      fetchedCount: places.length,
      matchedCount: matched.length,
    },
  };
}

export async function listLocalLeadsForUser(
  userId: string,
): Promise<LocalBusinessLeadRecord[]> {
  if (isEngineMode()) {
    const data = await engineData<{ items?: LocalBusinessLeadRecord[] }>(
      "/api/local-leads",
    );
    return data.items ?? [];
  }
  const store = await getStore();
  return store.listLocalLeads(userId);
}

export async function listContactedLocalLeadsForUser(
  userId: string,
): Promise<LocalBusinessLeadRecord[]> {
  if (isEngineMode()) {
    const leads = await listLocalLeadsForUser(userId);
    return leads.filter((lead) => lead.contacted);
  }
  const store = await getStore();
  return store.listContactedLocalLeads(userId);
}

function toStoreLocalLeadQuery(
  query: LocalLeadListQueryInput,
  overrides: Partial<LocalLeadListQuery> = {},
): LocalLeadListQuery {
  return {
    page: query.page,
    limit: query.limit,
    websiteStatus: query.status,
    contact: query.contact,
    query: query.q,
    sort: query.sort,
    ...overrides,
  };
}

export async function listLocalLeadsPageForUser(
  userId: string,
  query: LocalLeadListQueryInput,
  options: { store?: DataStore } = {},
): Promise<LocalLeadPageResult> {
  const store = options.store ?? (await getStore());
  const storeQuery = toStoreLocalLeadQuery(query);
  if (store.listLocalLeadsPage) {
    return store.listLocalLeadsPage(userId, storeQuery);
  }
  return buildLocalLeadPage(await store.listLocalLeads(userId), storeQuery);
}

export async function listContactedLocalLeadsPageForUser(
  userId: string,
  query: LocalLeadListQueryInput,
  options: { store?: DataStore } = {},
): Promise<LocalLeadPageResult> {
  const store = options.store ?? (await getStore());
  const storeQuery = toStoreLocalLeadQuery(query, {
    contact: "contacted",
    sort: "contacted",
  });
  if (store.listLocalLeadsPage) {
    return store.listLocalLeadsPage(userId, storeQuery);
  }
  return buildLocalLeadPage(await store.listLocalLeads(userId), storeQuery);
}

export async function listCurrentLocalLeadsPageForUser(
  userId: string,
  placeIds: string[],
  query: LocalLeadListQueryInput,
  options: { store?: DataStore } = {},
): Promise<LocalLeadPageResult> {
  const store = options.store ?? (await getStore());
  const storeQuery = toStoreLocalLeadQuery(query, {
    placeIds: Array.from(new Set(placeIds.filter(Boolean))),
  });
  if (store.listLocalLeadsPage) {
    return store.listLocalLeadsPage(userId, storeQuery);
  }
  return buildLocalLeadPage(await store.listLocalLeads(userId), storeQuery);
}

export async function getLocalLeadForUser(
  userId: string,
  leadId: string,
  options: { store?: DataStore } = {},
): Promise<LocalBusinessLeadRecord> {
  if (isEngineMode() && !options.store) {
    for (let page = 1; page <= 5; page += 1) {
      const result = await engineData<LocalLeadPageResult>("/api/local-leads", {
        searchParams: { page, limit: 100 },
      });
      const found = result.items?.find((lead) => lead.id === leadId);
      if (found) return found;
      if (!result.hasMore) break;
    }
    throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
  }
  const store = options.store ?? (await getStore());
  const leads = await store.listLocalLeads(userId);
  const found = leads.find((lead) => lead.id === leadId);
  if (!found) {
    throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
  }
  return found;
}

export async function updateLocalLeadContactedForUser(
  userId: string,
  leadId: string,
  contacted: boolean,
): Promise<LocalBusinessLeadRecord> {
  if (isEngineMode()) {
    try {
      const data = await engineData<{ lead: LocalBusinessLeadRecord }>(
        `/api/local-leads/${encodeURIComponent(leadId)}`,
        { method: "PATCH", body: { contacted } },
      );
      return data.lead;
    } catch (error) {
      if (isNotFoundApiError(error)) {
        throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
      }
      throw error;
    }
  }
  const store = await getStore();
  const updated = await store.updateLocalLeadContacted(
    userId,
    leadId,
    contacted,
  );
  if (!updated) {
    throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
  }
  return updated;
}

export async function deleteLocalLeadForUser(
  userId: string,
  leadId: string,
): Promise<void> {
  if (isEngineMode()) {
    try {
      await engineData<{ deleted: boolean }>(
        `/api/local-leads/${encodeURIComponent(leadId)}`,
        { method: "DELETE" },
      );
      return;
    } catch (error) {
      if (isNotFoundApiError(error)) {
        throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
      }
      throw error;
    }
  }
  const store = await getStore();
  const deleted = await store.deleteLocalLead(userId, leadId);
  if (!deleted) {
    throw new ApiError("NOT_FOUND", "Local lead not found.", 404);
  }
}
