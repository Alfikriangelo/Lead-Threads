/**
 * Central place for details that must stay in sync with the PRD.
 * Set NEXT_PUBLIC_SITE_URL to the production origin before deploying so
 * canonical links, robots.txt, and sitemap.xml point at the live domain.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://threadsleadfinder.com"
).replace(/\/+$/, "");

export const SITE_NAME = "Threads Lead Finder";

/** Monitored privacy contact. Confirm mailbox ownership before publishing. */
export const CONTACT_EMAIL = "alfikriwork@gmail.com";

/** Portfolio link included in every suggested reply draft. */
export const PORTFOLIO_URL = "https://alfikriportfolio.vercel.app/";

/** Maximum characters allowed in a Threads text reply. */
export const THREADS_REPLY_MAX_CHARS = 500;

export const POLICY_EFFECTIVE_DATE = "2026-12-22";
export const POLICY_LAST_UPDATED = "2026-12-25";
export const POLICY_VERSION = "1.4";

export const POLICY_LAST_UPDATED_LABEL = "25 December 2026";
export const POLICY_EFFECTIVE_DATE_LABEL = "22 December 2026";

export const privacyMailto = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
  "Privacy Request",
)}`;
