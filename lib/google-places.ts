/**
 * Pure Google Places API (New) helpers for local-business lead discovery.
 * Safe to import from tests and server code; never exposes the API key.
 */

import type {
  LocalLeadConfidence,
  LocalLeadUpsertInput,
  LocalLeadViewport,
  LocalWebsiteFilter,
  LocalWebsiteStatus,
} from "@/lib/domain";

export const GOOGLE_PLACES_TEXT_SEARCH_URL =
  "https://places.googleapis.com/v1/places:searchText";

/** Maximum page size accepted by Text Search (New). One request per search. */
export const GOOGLE_PLACES_PAGE_SIZE = 20;

export const GOOGLE_PLACES_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.nationalPhoneNumber",
  "places.internationalPhoneNumber",
  "places.websiteUri",
  "places.googleMapsUri",
  "places.location",
  "places.primaryType",
  "places.primaryTypeDisplayName",
  "places.rating",
  "places.userRatingCount",
  "places.businessStatus",
].join(",");

/**
 * Hosts that represent a social/profile page rather than a real business
 * website. Matching covers subdomains such as m.facebook.com.
 */
const SOCIAL_HOSTS = [
  "instagram.com",
  "facebook.com",
  "fb.com",
  "fb.me",
  "m.me",
  "threads.net",
  "threads.com",
  "tiktok.com",
  "twitter.com",
  "x.com",
  "linkedin.com",
  "youtube.com",
  "youtu.be",
  "wa.me",
  "wa.link",
  "whatsapp.com",
  "t.me",
  "telegram.me",
  "line.me",
  "linktr.ee",
  "linkin.bio",
  "beacons.ai",
  "bio.link",
  "taplink.cc",
  "taplink.at",
  "lynk.id",
  "s.id",
  "stan.store",
  "solo.to",
  "linkfly.to",
] as const;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = normalizeWhitespace(value);
  if (!normalized) return null;
  return normalized.slice(0, maxLength);
}

/** Accepts only absolute http(s) URLs; returns null for anything else. */
export function sanitizeHttpUrl(value: unknown, maxLength = 1000): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function classifyWebsiteUrl(
  rawUrl: string | null | undefined,
): LocalWebsiteStatus {
  const url = sanitizeHttpUrl(rawUrl);
  if (!url) return "NO_WEBSITE";
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  const social = SOCIAL_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  return social ? "SOCIAL_ONLY" : "HAS_WEBSITE";
}

export function websiteStatusMatchesFilter(
  status: LocalWebsiteStatus,
  filter: LocalWebsiteFilter,
): boolean {
  switch (filter) {
    case "no_website":
      return status === "NO_WEBSITE";
    case "no_real_website":
      return status !== "HAS_WEBSITE";
    case "has_website":
      return status === "HAS_WEBSITE";
    case "all":
    default:
      return true;
  }
}

export function buildPlacesTextQuery(query: string, location?: string): string {
  const cleanQuery = normalizeWhitespace(query);
  const cleanLocation = normalizeWhitespace(location ?? "");
  if (!cleanLocation) return cleanQuery;
  if (cleanQuery.toLowerCase().includes(cleanLocation.toLowerCase())) {
    return cleanQuery;
  }
  return `${cleanQuery} in ${cleanLocation}`;
}

export type GooglePlacesRequestBody = {
  textQuery: string;
  pageSize: number;
  languageCode: string;
  locationRestriction?: {
    rectangle: {
      low: { latitude: number; longitude: number };
      high: { latitude: number; longitude: number };
    };
  };
  rankPreference?: "DISTANCE";
};

export function buildGooglePlacesRequestBody(
  query: string,
  location?: string,
  viewport?: LocalLeadViewport,
): GooglePlacesRequestBody {
  if (viewport) {
    return {
      textQuery: normalizeWhitespace(query),
      pageSize: GOOGLE_PLACES_PAGE_SIZE,
      languageCode: "id",
      locationRestriction: {
        rectangle: {
          low: { latitude: viewport.south, longitude: viewport.west },
          high: { latitude: viewport.north, longitude: viewport.east },
        },
      },
      rankPreference: "DISTANCE",
    };
  }
  return {
    textQuery: buildPlacesTextQuery(query, location),
    pageSize: GOOGLE_PLACES_PAGE_SIZE,
    languageCode: "id",
  };
}

export function isPointInViewport(
  latitude: number | null,
  longitude: number | null,
  viewport: LocalLeadViewport,
): boolean {
  if (latitude === null || longitude === null) return false;
  return (
    latitude >= viewport.south &&
    latitude <= viewport.north &&
    longitude >= viewport.west &&
    longitude <= viewport.east
  );
}

/** Stable cache key for a local-lead query, ignoring case and extra spacing. */
export function normalizeLocalLeadQuery(query: string): string {
  return normalizeWhitespace(query).toLowerCase();
}

/** True when a map viewport is fully inside a previously fetched area. */
export function viewportWithinArea(
  viewport: LocalLeadViewport,
  area: LocalLeadViewport,
): boolean {
  const epsilon = 1e-6;
  return (
    viewport.north <= area.north + epsilon &&
    viewport.south >= area.south - epsilon &&
    viewport.east <= area.east + epsilon &&
    viewport.west >= area.west - epsilon
  );
}

function textFromLocalized(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  return cleanText((value as { text?: unknown }).text, 200);
}

function readCoordinate(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function readRating(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 5) return null;
  return Math.round(value * 10) / 10;
}

function readReviewCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0) return null;
  return Math.floor(value);
}

function computeConfidence(fields: {
  address: string | null;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
  rating: number | null;
  reviewCount: number | null;
}): LocalLeadConfidence {
  const hasCoordinates =
    fields.latitude !== null && fields.longitude !== null;
  const hasAddress = Boolean(fields.address);
  if (!hasCoordinates || !hasAddress) return "low";
  const hasContact = Boolean(fields.phone);
  const hasRating =
    fields.rating !== null &&
    fields.reviewCount !== null &&
    fields.reviewCount > 0;
  if (hasContact || hasRating) return "high";
  return "medium";
}

function parseGooglePlace(raw: unknown): LocalLeadUpsertInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const placeId = cleanText(record.id, 300);
  const name = textFromLocalized(record.displayName);
  if (!placeId || !name) return null;

  const address = cleanText(record.formattedAddress, 500);
  const phone =
    cleanText(record.nationalPhoneNumber, 80) ??
    cleanText(record.internationalPhoneNumber, 80);
  const websiteUrl = sanitizeHttpUrl(record.websiteUri);
  const googleMapsUrl =
    sanitizeHttpUrl(record.googleMapsUri) ??
    `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;

  const rawLocation =
    record.location && typeof record.location === "object"
      ? (record.location as Record<string, unknown>)
      : null;
  const rawLatitude = readCoordinate(rawLocation?.latitude, -90, 90);
  const rawLongitude = readCoordinate(rawLocation?.longitude, -180, 180);
  const hasCoordinates = rawLatitude !== null && rawLongitude !== null;
  const latitude = hasCoordinates ? rawLatitude : null;
  const longitude = hasCoordinates ? rawLongitude : null;

  const rating = readRating(record.rating);
  const reviewCount = readReviewCount(record.userRatingCount);

  const primaryDisplay = textFromLocalized(record.primaryTypeDisplayName);
  const primaryType = cleanText(record.primaryType, 120);
  const category =
    cleanText(primaryDisplay, 120) ??
    (primaryType ? primaryType.replace(/_/g, " ").slice(0, 120) : null);

  const businessStatus = cleanText(record.businessStatus, 40)?.toUpperCase() ?? null;

  return {
    placeId,
    name,
    category,
    address,
    phone,
    websiteUrl,
    websiteStatus: classifyWebsiteUrl(websiteUrl),
    googleMapsUrl,
    latitude,
    longitude,
    rating,
    reviewCount,
    businessStatus: businessStatus || null,
    source: "google_places",
    confidence: computeConfidence({
      address,
      phone,
      latitude,
      longitude,
      rating,
      reviewCount,
    }),
  };
}

/**
 * Parses a Text Search response into safe, deduplicated lead inputs.
 * Throws only when the response envelope itself is malformed.
 */
export function parseGooglePlacesResponse(
  payload: unknown,
): LocalLeadUpsertInput[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid Google Places response");
  }
  const rawPlaces = (payload as { places?: unknown }).places;
  if (rawPlaces === undefined || rawPlaces === null) return [];
  if (!Array.isArray(rawPlaces)) {
    throw new Error("Invalid Google Places response");
  }

  const seen = new Set<string>();
  const places: LocalLeadUpsertInput[] = [];
  for (const item of rawPlaces) {
    const parsed = parseGooglePlace(item);
    if (!parsed || seen.has(parsed.placeId)) continue;
    seen.add(parsed.placeId);
    places.push(parsed);
  }
  return places;
}
