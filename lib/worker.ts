import "server-only";
import { cookies } from "next/headers";
import { ApiError } from "@/lib/api";
import { getWorkerApiOrigin, isCookieSecure } from "@/lib/env";

type WorkerEnvelope<T> =
  | { success: true; data: T }
  | { success: false; error?: { code?: string; message?: string } };

export type WorkerRequestOptions = {
  method?: string;
  body?: unknown;
  searchParams?: Record<string, string | number | boolean | null | undefined>;
  /** Explicit Cookie header; defaults to the current Next request cookies. */
  cookie?: string;
};

export type WorkerRawResponse = {
  status: number;
  ok: boolean;
  data: unknown;
  headers: Headers;
};

async function currentCookieHeader(): Promise<string> {
  try {
    const store = await cookies();
    return store
      .getAll()
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  } catch {
    return "";
  }
}

export async function fetchWorkerRaw(
  path: string,
  options: WorkerRequestOptions = {},
): Promise<WorkerRawResponse> {
  const origin = getWorkerApiOrigin();
  if (!origin) {
    throw new ApiError(
      "WORKER_NOT_CONFIGURED",
      "The backend service is not configured.",
      503,
    );
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${origin}${normalizedPath}`);
  if (options.searchParams) {
    for (const [key, value] of Object.entries(options.searchParams)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }

  const cookieHeader = options.cookie ?? (await currentCookieHeader());
  const requestHeaders: Record<string, string> = {
    Accept: "application/json",
  };
  if (cookieHeader) requestHeaders.Cookie = cookieHeader;
  if (options.body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers: requestHeaders,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      "WORKER_UNAVAILABLE",
      "The backend service is unavailable. Please try again.",
      503,
    );
  }

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      data = null;
    }
  }
  return {
    status: response.status,
    ok: response.ok,
    data,
    headers: response.headers,
  };
}

export async function workerData<T>(
  path: string,
  options: WorkerRequestOptions = {},
): Promise<T> {
  const response = await fetchWorkerRaw(path, options);
  if (!response.ok) {
    const failure =
      response.data &&
      typeof response.data === "object" &&
      (response.data as WorkerEnvelope<unknown>).success === false
        ? (response.data as Extract<WorkerEnvelope<unknown>, { success: false }>)
            .error
        : undefined;
    throw new ApiError(
      failure?.code ?? "REQUEST_FAILED",
      failure?.message ?? "Something went wrong. Please try again.",
      response.status,
    );
  }
  const payload = response.data;
  if (
    payload &&
    typeof payload === "object" &&
    (payload as WorkerEnvelope<T>).success === true &&
    "data" in payload
  ) {
    return (payload as { success: true; data: T }).data;
  }
  return payload as T;
}

function parseCookieAttributes(raw: string): {
  name: string;
  value: string;
  options: {
    httpOnly?: boolean;
    sameSite?: "lax" | "strict" | "none";
    secure?: boolean;
    path?: string;
    domain?: string;
    maxAge?: number;
    expires?: Date;
  };
} | null {
  const parts = raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const pair = parts[0];
  const separator = pair.indexOf("=");
  if (separator <= 0) return null;
  const name = pair.slice(0, separator).trim();
  const value = pair.slice(separator + 1).trim();
  const options: {
    httpOnly?: boolean;
    sameSite?: "lax" | "strict" | "none";
    secure?: boolean;
    path?: string;
    domain?: string;
    maxAge?: number;
    expires?: Date;
  } = {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: isCookieSecure(),
  };
  for (const attribute of parts.slice(1)) {
    const eq = attribute.indexOf("=");
    const key = (eq >= 0 ? attribute.slice(0, eq) : attribute)
      .trim()
      .toLowerCase();
    const val = eq >= 0 ? attribute.slice(eq + 1).trim() : "";
    if (key === "path" && val) options.path = val;
    else if (key === "domain" && val) options.domain = val;
    else if (key === "max-age") {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) options.maxAge = parsed;
    } else if (key === "expires") {
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) options.expires = parsed;
    } else if (key === "secure") options.secure = true;
    else if (key === "httponly") options.httpOnly = true;
    else if (key === "samesite") {
      const normalized = val.toLowerCase();
      options.sameSite =
        normalized === "strict"
          ? "strict"
          : normalized === "none"
            ? "none"
            : "lax";
    }
  }
  return { name, value, options };
}

/** Copies Worker `Set-Cookie` headers onto the Next response cookies. */
export async function applyWorkerSetCookies(
  headers: Headers,
): Promise<void> {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  const rawCookies =
    typeof extended.getSetCookie === "function"
      ? extended.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie") as string]
        : [];
  if (rawCookies.length === 0) return;
  const cookieStore = await cookies();
  for (const raw of rawCookies) {
    const parsed = parseCookieAttributes(raw);
    if (!parsed) continue;
    cookieStore.set(parsed.name, parsed.value, parsed.options);
  }
}

export function isNotFoundApiError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
