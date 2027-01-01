export type ApiFailure = { code: string; message: string };

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiFailure };

type ApiRequestInit = Omit<RequestInit, "body"> & { json?: unknown };

type EnvelopeSuccess<T> = { success: true; data: T };
type EnvelopeFailure = {
  success: false;
  error?: Partial<ApiFailure>;
};

/** Small fetch wrapper for client components calling our own route handlers. */
export async function apiRequest<T = unknown>(
  url: string,
  init: ApiRequestInit = {},
): Promise<ApiResult<T>> {
  const { json, headers, ...rest } = init;
  try {
    const response = await fetch(url, {
      ...rest,
      cache: "no-store",
      headers: {
        Accept: "application/json",
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });

    let payload: unknown = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const failure =
        payload && typeof payload === "object"
          ? (payload as EnvelopeFailure).error
          : undefined;
      // Vercel's edge bot protection occasionally challenges a request before
      // it reaches the app. Browsers clear it automatically on page load, so
      // guide the user to refresh instead of showing a generic failure.
      if (failure?.code === "challenge") {
        return {
          ok: false,
          error: {
            code: "SECURITY_CHALLENGE",
            message:
              "A security check from the hosting provider is required. Refresh this page and try again.",
          },
        };
      }
      return {
        ok: false,
        error: {
          code: failure?.code ?? "REQUEST_FAILED",
          message:
            failure?.message ?? "Something went wrong. Please try again.",
        },
      };
    }

    if (
      payload &&
      typeof payload === "object" &&
      (payload as { success?: unknown }).success === true &&
      "data" in payload
    ) {
      return {
        ok: true,
        data: (payload as EnvelopeSuccess<T>).data,
      };
    }

    return { ok: true, data: payload as T };
  } catch {
    return {
      ok: false,
      error: {
        code: "NETWORK_ERROR",
        message: "Network error. Check your connection and try again.",
      },
    };
  }
}
