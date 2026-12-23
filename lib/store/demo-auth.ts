import "server-only";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { safeEqual, sha256Hex } from "@/lib/crypto";
import type { User } from "@/lib/domain";
import {
  toPublicUser,
  withDemoDb,
  type DemoSessionRecord,
  type DemoUserRecord,
} from "./demo-db";

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keyLength: number,
) => Promise<Buffer>;

export const DEMO_EMAIL = "demo@threadsleadfinder.local";
export const DEMO_FULL_NAME = "Demo Workspace";
export const DEMO_SESSION_COOKIE = "tlf_session";
export const DEMO_SESSION_DAYS = 30;

const SESSION_MAX_AGE_MS = DEMO_SESSION_DAYS * 24 * 60 * 60 * 1000;

export async function hashDemoPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyDemoPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  try {
    const [scheme, saltPart, hashPart] = stored.split("$");
    if (scheme !== "scrypt" || !saltPart || !hashPart) return false;
    const salt = Buffer.from(saltPart, "base64url");
    const expected = Buffer.from(hashPart, "base64url");
    const derived = await scrypt(password, salt, expected.length);
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function pruneSessions(db: { sessions: DemoSessionRecord[] }): void {
  const now = Date.now();
  db.sessions = db.sessions.filter(
    (session) => Date.parse(session.expiresAt) > now,
  );
}

export async function findDemoUserByEmail(
  email: string,
): Promise<DemoUserRecord | null> {
  return withDemoDb((db) => {
    const user = db.users.find(
      (item) => item.email.toLowerCase() === email.toLowerCase(),
    );
    return user ? { ...user } : null;
  });
}

export async function createDemoUser(input: {
  email: string;
  fullName: string;
  password: string;
}): Promise<User> {
  const passwordHash = await hashDemoPassword(input.password);
  return withDemoDb((db) => {
    const email = input.email.trim().toLowerCase();
    if (db.users.some((item) => item.email.toLowerCase() === email)) {
      throw new Error("An account with this email already exists.");
    }
    const timestamp = new Date().toISOString();
    const user: DemoUserRecord = {
      id: randomUUID(),
      email,
      fullName: input.fullName.trim(),
      passwordHash,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    db.users.push(user);
    return toPublicUser(user);
  });
}

export async function verifyDemoCredentials(
  email: string,
  password: string,
): Promise<User | null> {
  const user = await findDemoUserByEmail(email);
  if (!user) {
    // Spend comparable time so timing does not reveal account existence.
    await verifyDemoPassword(password, `scrypt$${randomBytes(16).toString("base64url")}$${randomBytes(64).toString("base64url")}`);
    return null;
  }
  const valid = await verifyDemoPassword(password, user.passwordHash);
  return valid ? toPublicUser(user) : null;
}

/** Creates a session and returns the opaque cookie token (only its hash is stored). */
export async function createDemoSession(userId: string): Promise<{
  token: string;
  expiresAt: Date;
}> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_MS);
  await withDemoDb((db) => {
    pruneSessions(db);
    db.sessions.push({
      id: randomUUID(),
      userId,
      tokenHash,
      expiresAt: expiresAt.toISOString(),
      createdAt: new Date().toISOString(),
    });
  });
  return { token, expiresAt };
}

export async function getDemoUserBySessionToken(
  token: string,
): Promise<User | null> {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  return withDemoDb((db) => {
    const session = db.sessions.find((item) =>
      safeEqual(item.tokenHash, tokenHash),
    );
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) return null;
    const user = db.users.find((item) => item.id === session.userId);
    return user ? toPublicUser(user) : null;
  });
}

export async function deleteDemoSession(token: string): Promise<void> {
  if (!token) return;
  const tokenHash = sha256Hex(token);
  await withDemoDb((db) => {
    db.sessions = db.sessions.filter(
      (session) => !safeEqual(session.tokenHash, tokenHash),
    );
  });
}

/** Ensures the shared demo workspace user exists, then starts a session. */
export async function ensureDemoUser(): Promise<User> {
  const existing = await findDemoUserByEmail(DEMO_EMAIL);
  if (existing) {
    return toPublicUser(existing);
  }
  const password = randomBytes(24).toString("base64url");
  try {
    return await createDemoUser({
      email: DEMO_EMAIL,
      fullName: DEMO_FULL_NAME,
      password,
    });
  } catch {
    const raced = await findDemoUserByEmail(DEMO_EMAIL);
    if (raced) return toPublicUser(raced);
    throw new Error("Could not prepare the demo workspace.");
  }
}
