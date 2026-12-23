import "server-only";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  ConnectedAccount,
  LeadAnalysisRecord,
  LeadRecord,
  PostRecord,
  ReplySuggestionRecord,
  SearchHistoryRecord,
  User,
} from "@/lib/domain";
import { getDemoDataFile } from "@/lib/env";

export type DemoUserRecord = User & { passwordHash: string };

export type DemoSessionRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
};

export type DemoDatabase = {
  version: 1;
  users: DemoUserRecord[];
  sessions: DemoSessionRecord[];
  connectedAccounts: ConnectedAccount[];
  searchHistory: SearchHistoryRecord[];
  posts: PostRecord[];
  analyses: LeadAnalysisRecord[];
  leads: LeadRecord[];
  replies: ReplySuggestionRecord[];
};

export function emptyDemoDatabase(): DemoDatabase {
  return {
    version: 1,
    users: [],
    sessions: [],
    connectedAccounts: [],
    searchHistory: [],
    posts: [],
    analyses: [],
    leads: [],
    replies: [],
  };
}

export function toPublicUser(record: DemoUserRecord): User {
  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function getDemoDbPath(): string {
  const configured = getDemoDataFile();
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.resolve(/*turbopackIgnore: true*/ process.cwd(), configured);
  }
  return path.join(process.cwd(), ".data", "demo-db.json");
}

function normalizeDatabase(raw: unknown): DemoDatabase {
  const base = emptyDemoDatabase();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<DemoDatabase>;
  return {
    version: 1,
    users: Array.isArray(value.users) ? value.users : [],
    sessions: Array.isArray(value.sessions) ? value.sessions : [],
    connectedAccounts: Array.isArray(value.connectedAccounts)
      ? value.connectedAccounts
      : [],
    searchHistory: Array.isArray(value.searchHistory) ? value.searchHistory : [],
    posts: Array.isArray(value.posts) ? value.posts : [],
    analyses: Array.isArray(value.analyses) ? value.analyses : [],
    leads: Array.isArray(value.leads) ? value.leads : [],
    replies: Array.isArray(value.replies) ? value.replies : [],
  };
}

async function readDatabase(): Promise<DemoDatabase> {
  const file = getDemoDbPath();
  try {
    const text = await fs.readFile(/*turbopackIgnore: true*/ file, "utf8");
    return normalizeDatabase(JSON.parse(text) as unknown);
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return emptyDemoDatabase();
    if (error instanceof SyntaxError) {
      throw new Error(
        "The local demo database file is not valid JSON. Move or delete .data/demo-db.json to reset demo mode.",
      );
    }
    throw error;
  }
}

async function writeDatabase(db: DemoDatabase): Promise<void> {
  const file = getDemoDbPath();
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(file), {
    recursive: true,
  });
  const serialized = `${JSON.stringify(db, null, 2)}\n`;
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(/*turbopackIgnore: true*/ temp, serialized, "utf8");
  try {
    await fs.rename(/*turbopackIgnore: true*/ temp, file);
  } catch {
    // Windows can transiently refuse a replace; fall back to a direct write.
    await fs.writeFile(/*turbopackIgnore: true*/ file, serialized, "utf8");
    await fs.rm(/*turbopackIgnore: true*/ temp, { force: true }).catch(
      () => undefined,
    );
  }
}

const globalForDemoDb = globalThis as unknown as {
  __tlfDemoDbQueue?: Promise<unknown>;
};

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const previous = globalForDemoDb.__tlfDemoDbQueue ?? Promise.resolve();
  const run = previous.then(task, task);
  globalForDemoDb.__tlfDemoDbQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Serializes read-modify-write access to the demo JSON database. */
export function withDemoDb<T>(
  mutator: (db: DemoDatabase) => T | Promise<T>,
): Promise<T> {
  return enqueue(async () => {
    const db = await readDatabase();
    const result = await mutator(db);
    await writeDatabase(db);
    return result;
  });
}
