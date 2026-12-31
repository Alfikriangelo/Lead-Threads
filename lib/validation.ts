import { z } from "zod";
import { getAppMode, getSearchLimits } from "./env";
import { THREADS_REPLY_MAX_CHARS } from "./site";
import {
  LEAD_CATEGORIES,
  LEAD_STATUSES,
  LOCAL_WEBSITE_FILTERS,
  LOCAL_WEBSITE_STATUSES,
  PRIORITIES,
  REPLY_REJECTION_REASONS,
  SEARCH_POST_LANGUAGES,
  THREADS_COMMUNITIES,
  isLeadCategory,
  isLeadStatus,
  isPriority,
  isThreadsCommunityId,
  normalizeDataSource,
  normalizeSearchSource,
  normalizeThreadsCommunityIds,
  type LeadCategory,
  type LeadFilters,
  type SearchSource,
  type ThreadsCommunityId,
} from "./domain";

const emailFormat = z.email();

/** Characters the search endpoint accepts in each keyword. */
const KEYWORD_PATTERN = /^[\p{L}\p{N}\p{M} '&.,+\-#@_/()]+$/u;

export function normalizeKeywords(raw: string[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const item of raw) {
    const keyword = item.trim().replace(/\s+/g, " ");
    if (!keyword) continue;
    const key = keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(keyword);
  }
  return keywords;
}

export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const optionalIsoDate = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined))
  .refine((value) => value === undefined || isValidIsoDate(value), {
    message: "Enter a valid date (YYYY-MM-DD).",
  });

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${max} characters.`)
    .optional()
    .transform((value) => (value ? value : undefined));

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => emailFormat.safeParse(value).success, {
    message: "Enter a valid email address.",
  });

export const loginSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(1, "Enter your password.")
    .max(200, "Password is too long."),
});

export const registerSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Enter your full name.")
      .max(80, "Keep your name under 80 characters."),
    email: emailSchema,
    password: z
      .string()
      .min(8, "Use at least 8 characters.")
      .max(72, "Keep your password under 72 characters."),
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export const demoRequestSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Enter your full name.")
      .max(80, "Keep your name under 80 characters.")
      .refine((value) => !/[\r\n\t]/.test(value), {
        message: "Enter your name on a single line.",
      }),
    email: emailSchema,
    company: z
      .string()
      .trim()
      .max(120, "Keep your company or workspace name under 120 characters.")
      .refine((value) => !/[\r\n\t]/.test(value), {
        message: "Enter your company or workspace name on a single line.",
      })
      .optional()
      .transform((value) => (value ? value : undefined)),
    message: z
      .string()
      .trim()
      .max(1000, "Keep your message under 1000 characters.")
      .optional()
      .transform((value) => (value ? value : undefined)),
  })
  .strict();

export type DemoRequestInput = z.infer<typeof demoRequestSchema>;

const keywordSchema = z
  .string()
  .trim()
  .min(2, "Each keyword must be at least 2 characters.")
  .max(100, "Keep each keyword under 100 characters.")
  .refine((value) => KEYWORD_PATTERN.test(value), {
    message:
      "Keywords can only contain letters, numbers, spaces, and basic punctuation.",
  });

const goalSchema = z
  .string()
  .trim()
  .max(300, "Keep your goal under 300 characters.")
  .optional()
  .transform((value) => (value ? value : undefined))
  .refine((value) => value === undefined || value.length >= 3, {
    message: "Describe your goal in at least 3 characters.",
  });

const searchSourceSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const normalized = normalizeSearchSource(value);
    if (
      !normalized ||
      (normalized === "demo" && getAppMode() !== "demo")
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Choose a supported data source.",
      });
      return z.NEVER;
    }
    return normalized as SearchSource;
  });

const categoryFilterSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined))
  .refine((value) => value === undefined || isLeadCategory(value), {
    message: "Choose a valid category.",
  });

const analysisStatusSchema = z
  .enum(["all", "relevant", "not_relevant"])
  .optional()
  .default("all");

const communityIdsSchema = z
  .array(
    z
      .string()
      .trim()
      .refine(isThreadsCommunityId, {
        message: "Choose a supported Threads Community.",
      }),
  )
  .max(
    THREADS_COMMUNITIES.length,
    "Too many Threads Communities selected.",
  )
  .optional()
  .default([])
  .transform((values): ThreadsCommunityId[] =>
    normalizeThreadsCommunityIds(values),
  );

export const searchSchema = z
  .object({
    /** Natural-language goal translated into a search plan by the planner. */
    goal: goalSchema,
    keywords: z.array(keywordSchema).optional(),
    /** Legacy v2.0 single-keyword field; still accepted for compatibility. */
    keyword: keywordSchema.optional(),
    source: searchSourceSchema,
    limit: z.coerce
      .number()
      .int("Limit must be a whole number.")
      .min(1, "Limit must be at least 1.")
      .optional(),
    analyze: z.boolean().optional().default(true),
    language: z.enum(SEARCH_POST_LANGUAGES).optional().default("all"),
    dateFrom: optionalIsoDate,
    dateTo: optionalIsoDate,
    category: categoryFilterSchema,
    analysisStatus: analysisStatusSchema,
    /** Owner-only Threads Communities included in combined live search. */
    communityIds: communityIdsSchema,
    /** Opaque connector cursor for loading the next page of results. */
    cursor: z
      .string()
      .trim()
      .max(500, "The cursor is too long.")
      .optional()
      .transform((value) => (value ? value : undefined)),
  })
  .strict()
  .superRefine((data, ctx) => {
    const limits = getSearchLimits();
    const rawKeywords = [...(data.keywords ?? []), ...(data.keyword ? [data.keyword] : [])];
    if (rawKeywords.length === 0 && !data.goal) {
      ctx.addIssue({
        code: "custom",
        path: ["goal"],
        message: "Describe your goal or enter at least one keyword.",
      });
    }
    const keywords = normalizeKeywords(rawKeywords);
    if (keywords.length > limits.maxKeywords) {
      ctx.addIssue({
        code: "custom",
        path: ["keywords"],
        message: `Use at most ${limits.maxKeywords} keywords per search.`,
      });
    }
    if (data.limit !== undefined && data.limit > limits.maxResults) {
      ctx.addIssue({
        code: "custom",
        path: ["limit"],
        message: `Limit must be ${limits.maxResults} or fewer.`,
      });
    }
    if (data.dateFrom && data.dateTo && data.dateFrom > data.dateTo) {
      ctx.addIssue({
        code: "custom",
        path: ["dateTo"],
        message: "End date must be on or after the start date.",
      });
    }
    if (data.communityIds.length > 0 && data.source !== "ckelepel_threads") {
      ctx.addIssue({
        code: "custom",
        path: ["communityIds"],
        message:
          "Threads Communities are only supported by Live Threads search.",
      });
    }
  })
  .transform((data) => {
    const limits = getSearchLimits();
    const keywords = normalizeKeywords([
      ...(data.keywords ?? []),
      ...(data.keyword ? [data.keyword] : []),
    ]);
    const limit = Math.min(data.limit ?? Math.min(20, limits.maxResults), limits.maxResults);
    return {
      ...data,
      keywords,
      keyword: keywords.join(", "),
      limit,
      // Goal matching depends on AI signals, so a goal search always analyzes.
      analyze: data.analyze || Boolean(data.goal),
    };
  });

export type SearchInput = z.output<typeof searchSchema>;

const scheduleGoalSchema = z
  .string()
  .trim()
  .max(300, "Keep your goal under 300 characters.")
  .optional()
  .default("")
  .refine((value) => value.length === 0 || value.length >= 3, {
    message: "Describe your goal in at least 3 characters.",
  });

export const searchScheduleSchema = z
  .object({
    enabled: z.boolean().optional().default(false),
    goal: scheduleGoalSchema,
    keywords: z.array(keywordSchema).optional().default([]),
    source: searchSourceSchema,
    language: z.enum(SEARCH_POST_LANGUAGES).optional().default("all"),
    limit: z.coerce
      .number()
      .int("Limit must be a whole number.")
      .min(1, "Limit must be at least 1.")
      .optional(),
    autoReply: z.boolean().optional().default(false),
    maxRepliesPerRun: z.coerce
      .number()
      .int("Replies per run must be a whole number.")
      .min(1, "Send at least 1 reply per run.")
      .max(20, "Send at most 20 replies per run.")
      .optional()
      .default(3),
    /** Owner-only Threads Communities included in combined live search. */
    communityIds: communityIdsSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const limits = getSearchLimits();
    const keywords = normalizeKeywords(data.keywords);
    if (data.goal.length === 0 && keywords.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["goal"],
        message: "Describe your goal or enter at least one keyword.",
      });
    }
    if (keywords.length > limits.maxKeywords) {
      ctx.addIssue({
        code: "custom",
        path: ["keywords"],
        message: `Use at most ${limits.maxKeywords} keywords per schedule.`,
      });
    }
    const limit = data.limit ?? Math.min(20, limits.maxResults);
    if (limit > limits.maxResults) {
      ctx.addIssue({
        code: "custom",
        path: ["limit"],
        message: `Limit must be ${limits.maxResults} or fewer.`,
      });
    }
    if (data.communityIds.length > 0 && data.source !== "ckelepel_threads") {
      ctx.addIssue({
        code: "custom",
        path: ["communityIds"],
        message:
          "Threads Communities are only supported by Live Threads search.",
      });
    }
  })
  .transform((data) => {
    const limits = getSearchLimits();
    return {
      ...data,
      keywords: normalizeKeywords(data.keywords),
      limit: Math.min(
        data.limit ?? Math.min(20, limits.maxResults),
        limits.maxResults,
      ),
    };
  });

export type ScheduleInput = z.output<typeof searchScheduleSchema>;

/** True when a validation failure is an extra/unsupported field. */
export function hasUnsupportedKeys(error: z.ZodError): boolean {
  return error.issues.some(
    (issue) =>
      issue.code === "unrecognized_keys" ||
      (issue.code === "custom" &&
        /unsupported filter/i.test(issue.message)),
  );
}

export function unsupportedKeysMessage(error: z.ZodError): string {
  const keys = new Set<string>();
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) keys.add(key);
    }
  }
  if (keys.size > 0) {
    return `Unsupported filter: ${Array.from(keys).join(", ")}.`;
  }
  return firstIssue(error);
}

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const leadListQuerySchema = z
  .object({
    q: optionalText(100),
    status: z.enum(LEAD_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    category: z.enum(LEAD_CATEGORIES).optional(),
    source: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value : undefined))
      .transform((value, ctx) => {
        if (value === undefined) return undefined;
        const normalized = normalizeDataSource(value);
        if (!normalized) {
          ctx.addIssue({ code: "custom", message: "Choose a valid source." });
          return z.NEVER;
        }
        return normalized;
      }),
    page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  })
  .strict();

export type LeadListQuery = z.output<typeof leadListQuerySchema>;

/** Map viewport (north/south/east/west bounds) for auto-loading nearby leads. */
export const localLeadViewportSchema = z
  .object({
    north: z.number().finite().min(-90).max(90),
    south: z.number().finite().min(-90).max(90),
    east: z.number().finite().min(-180).max(180),
    west: z.number().finite().min(-180).max(180),
  })
  .strict()
  .refine((value) => value.north > value.south, {
    message: "Map north bound must be greater than south bound.",
  })
  .refine((value) => value.east > value.west, {
    message: "Map east bound must be greater than west bound.",
  });

/** Google Places local-business search input. Filtering happens server-side. */
export const localLeadSearchSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(2, "Enter a business category or keyword (at least 2 characters).")
      .max(120, "Keep the search query under 120 characters.")
      .transform((value) => value.replace(/\s+/g, " ")),
    location: z
      .string()
      .trim()
      .max(120, "Keep the location under 120 characters.")
      .optional()
      .default("")
      .transform((value) => value.replace(/\s+/g, " ")),
    websiteFilter: z.enum(LOCAL_WEBSITE_FILTERS).optional().default("all"),
    requirePhone: z.boolean().optional().default(false),
    bounds: localLeadViewportSchema.optional(),
    limit: z.coerce
      .number()
      .int("Limit must be a whole number.")
      .min(1, "Limit must be at least 1.")
      .max(20, "Limit must be 20 or fewer.")
      .optional()
      .default(20),
  })
  .strict();

export type LocalLeadSearchInput = z.output<typeof localLeadSearchSchema>;

/** Marks a saved local business lead as contacted or not contacted. */
export const localLeadContactedSchema = z
  .object({
    contacted: z.boolean(),
  })
  .strict();

export type LocalLeadContactedInput = z.output<
  typeof localLeadContactedSchema
>;

/** Requests an AI-generated WhatsApp outreach message for a saved local lead. */
export const localLeadOutreachRequestSchema = z
  .object({
    leadId: z.string().trim().min(1).max(100),
  })
  .strict();

export type LocalLeadOutreachRequestInput = z.output<
  typeof localLeadOutreachRequestSchema
>;

/** Server-side pagination and filters for saved/local business leads. */
export const localLeadListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(15),
    status: z.enum(LOCAL_WEBSITE_STATUSES).optional(),
    contact: z.enum(["contacted", "uncontacted"]).optional(),
    q: optionalText(100),
    sort: z.enum(["recent", "contacted"]).optional().default("recent"),
  })
  .strict();

export type LocalLeadListQueryInput = z.output<
  typeof localLeadListQuerySchema
>;

/** Paged current-search results restricted to the active search's place ids. */
export const localLeadCurrentResultsSchema = localLeadListQuerySchema.extend({
  placeIds: z
    .array(z.string().trim().min(1).max(200))
    .max(1000)
    .optional()
    .default([]),
});

export type LocalLeadCurrentResultsInput = z.output<
  typeof localLeadCurrentResultsSchema
>;

/** Server-side pagination + category filter for stored search results. */
export const searchHistoryResultsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(10),
    categories: z
      .string()
      .trim()
      .optional()
      .transform((value) =>
        value
          ? Array.from(
              new Set(
                value
                  .split(",")
                  .map((item) => item.trim())
                  .filter(Boolean),
              ),
            )
          : [],
      )
      .transform((values, ctx) => {
        const invalid = values.filter((value) => !isLeadCategory(value));
        if (invalid.length > 0) {
          ctx.addIssue({
            code: "custom",
            message: `Unknown category: ${invalid[0]}`,
          });
          return z.NEVER;
        }
        return values as LeadCategory[];
      }),
  })
  .strict();

export type SearchHistoryResultsQueryInput = z.output<
  typeof searchHistoryResultsQuerySchema
>;

export const importSchema = z.object({
  content: z
    .string()
    .trim()
    .min(10, "Paste at least 10 characters of the post.")
    .max(1000, "Keep the imported post under 1,000 characters."),
  authorIdentifier: optionalText(80),
  publishedAt: optionalIsoDate,
  permalink: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined))
    .refine(
      (value) => {
        if (!value) return true;
        try {
          const url = new URL(value);
          return url.protocol === "https:" || url.protocol === "http:";
        } catch {
          return false;
        }
      },
      { message: "Enter a valid http(s) link." },
    )
    .refine((value) => !value || value.length <= 500, {
      message: "Keep the link under 500 characters.",
    }),
});

export type ImportInput = z.output<typeof importSchema>;

export const saveLeadSchema = z.object({
  postId: z.string().min(1, "Missing post reference.").max(100),
  analysisId: z
    .string()
    .min(1, "Missing analysis reference.")
    .max(100)
    .optional(),
});

export const updateLeadSchema = z
  .object({
    status: z.enum(LEAD_STATUSES).optional(),
    notes: z
      .string()
      .max(4000, "Keep notes under 4,000 characters.")
      .optional(),
  })
  .refine((data) => data.status !== undefined || data.notes !== undefined, {
    message: "Nothing to update.",
  });

export type UpdateLeadInput = z.output<typeof updateLeadSchema>;

export const replyUpdateSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Reply cannot be empty.")
    .max(
      THREADS_REPLY_MAX_CHARS,
      `Keep the reply under ${THREADS_REPLY_MAX_CHARS} characters.`,
    ),
});

export const replySendSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Reply cannot be empty.")
    .max(
      THREADS_REPLY_MAX_CHARS,
      `Keep the reply under ${THREADS_REPLY_MAX_CHARS} characters.`,
    ),
});

export const feedbackSchema = z.object({
  feedback: z.enum(["relevant", "irrelevant"]),
});

export const replyOutcomeSchema = z
  .object({
    evaluation: z.enum(["good", "bad", "pending"]),
    rejectionReason: z.enum(REPLY_REJECTION_REASONS).nullable().optional(),
    rejectionNotes: z
      .string()
      .trim()
      .max(300, "Keep rejection notes under 300 characters.")
      .nullable()
      .optional()
      .transform((value) =>
        value === undefined ? undefined : value ? value : null,
      ),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.evaluation !== "bad" &&
      data.rejectionReason !== undefined &&
      data.rejectionReason !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["rejectionReason"],
        message: "Choose a rejection reason only for a rejected reply.",
      });
    }
  });

export type ReplyOutcomeInput = z.output<typeof replyOutcomeSchema>;

export const profileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Enter your full name.")
    .max(80, "Keep your name under 80 characters."),
});

export const signOutSchema = z.object({});

/** Owner-only Threads session cookie paste payload. Never echoed back. */
export const threadsHomeFeedCookieSchema = z
  .object({
    cookie: z
      .string()
      .trim()
      .min(8, "Paste the full Threads session cookie.")
      .max(20_000, "Keep the cookie under 20,000 characters.")
      .refine((value) => !/[\r\n\u0000-\u001f\u007f]/.test(value), {
        message: "The cookie contains invalid characters.",
      })
      .refine((value) => value.includes("="), {
        message: "Paste the cookie in name=value format.",
      }),
  })
  .strict();

export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Please check the form and try again.";
}

export function parseLeadFilters(params: {
  status?: string | null;
  priority?: string | null;
  category?: string | null;
  source?: string | null;
  q?: string | null;
}): LeadFilters {
  return {
    status: isLeadStatus(params.status) ? params.status : undefined,
    priority: isPriority(params.priority) ? params.priority : undefined,
    category: isLeadCategory(params.category) ? params.category : undefined,
    source: normalizeDataSource(params.source) ?? undefined,
    query: params.q?.trim().slice(0, 100) || undefined,
  };
}

/** Builds a validated lead list query from URL search params. */
export function leadListQueryFromParams(
  params: Record<string, string | string[] | undefined>,
): Record<string, string | number | undefined> {
  const single = (value: string | string[] | undefined): string | undefined => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (Array.isArray(value)) {
      const first = value[0]?.trim();
      return first && first.length > 0 ? first : undefined;
    }
    return undefined;
  };
  const page = single(params.page);
  const limit = single(params.limit);
  return {
    q: single(params.q),
    status: single(params.status),
    priority: single(params.priority),
    category: single(params.category),
    source: single(params.source),
    page: page && /^\d+$/.test(page) ? Number(page) : undefined,
    limit: limit && /^\d+$/.test(limit) ? Number(limit) : undefined,
  };
}

/** Builds a validated pagination query from URLSearchParams. */
export function paginationQueryFromUrl(
  searchParams: URLSearchParams,
): { page?: number; limit?: number } {
  const page = searchParams.get("page");
  const limit = searchParams.get("limit");
  return {
    page: page && /^\d+$/.test(page) ? Number(page) : undefined,
    limit: limit && /^\d+$/.test(limit) ? Number(limit) : undefined,
  };
}

/**
 * Only allow same-origin, path-relative redirects after auth.
 * Blocks absolute URLs, protocol-relative URLs, backslashes, API routes,
 * and auth pages (which would loop).
 */
export function safeNextPath(
  value: unknown,
  fallback = "/dashboard",
): string {
  if (typeof value !== "string") return fallback;
  const next = value.trim();
  if (!next.startsWith("/")) return fallback;
  if (next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (next.includes("\\") || /[\r\n\t]/.test(next)) return fallback;
  if (next.startsWith("/api/")) return fallback;
  if (/^\/(login|register|request-demo)(?:[/?#]|$)/.test(next)) return fallback;
  return next;
}
