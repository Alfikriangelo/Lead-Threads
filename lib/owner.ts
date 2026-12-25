/**
 * Server-enforced owner capability for the Threads home-feed source.
 * Pure helper shared by routes, scheduler, services, and tests.
 */
export const THREADS_HOME_FEED_OWNER_EMAIL = "alfikriwork@gmail.com";

export function normalizeAccountEmail(
  email: string | null | undefined,
): string {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

export function isThreadsHomeFeedOwnerEmail(
  email: string | null | undefined,
): boolean {
  return normalizeAccountEmail(email) === THREADS_HOME_FEED_OWNER_EMAIL;
}

export function isThreadsHomeFeedOwner(
  user: { email?: string | null } | null | undefined,
): boolean {
  return Boolean(user && isThreadsHomeFeedOwnerEmail(user.email));
}
