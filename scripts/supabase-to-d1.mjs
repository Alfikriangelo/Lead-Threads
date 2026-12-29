#!/usr/bin/env node
/**
 * Converts a JSON backup exported from Supabase (by scripts/backup-supabase.ps1)
 * into D1-compatible SQLite INSERT statements.
 *
 * Usage:
 *   node scripts/supabase-to-d1.mjs <backupJsonDir> <outDir>
 *
 * Reads <backupJsonDir>/<table>.json and <backupJsonDir>/auth_users.json.
 * Writes <outDir>/d1-data.sql and chunk files <outDir>/chunks/NNNN.sql.
 */
import fs from "node:fs";
import path from "node:path";

const jsonDir = process.argv[2];
const outDir = process.argv[3];
if (!jsonDir || !outDir) {
  console.error("usage: node scripts/supabase-to-d1.mjs <backupJsonDir> <outDir>");
  process.exit(1);
}

const jsonCols = new Set([
  "parameters",
  "requirements",
  "topics",
  "preferences",
  "metadata",
  "payload",
  "keywords",
  "community_ids",
]);
const boolCols = new Set([
  "is_relevant",
  "analysis_deferred",
  "enabled",
  "auto_reply",
  "analysis_pending",
  "contacted",
  "require_phone",
]);
const timestampCols = new Set([
  "created_at",
  "updated_at",
  "completed_at",
  "published_at",
  "retrieved_at",
  "seen_in_search_at",
  "feedback_updated_at",
  "last_learned_at",
  "last_run_at",
  "started_at",
  "finished_at",
  "first_seen_at",
  "last_seen_at",
  "resolved_at",
  "sent_at",
  "contacted_at",
  "claimed_at",
  "lease_expires_at",
  "available_at",
  "token_expires_at",
  "fetched_at",
  "email_confirmed_at",
  "last_sign_in_at",
  "lease_expires_at",
]);

function sqlValue(value, col) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (boolCols.has(col)) {
    if (typeof value === "string") {
      return value === "true" || value === "1" ? "1" : "0";
    }
    return value ? "1" : "0";
  }
  if (typeof value === "object") {
    return quote(JSON.stringify(value));
  }
  if (jsonCols.has(col)) {
    // Already a JSON encoded string (from jsonb columns) or plain string.
    const text = String(value);
    try {
      const parsed = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object") {
        return quote(JSON.stringify(parsed));
      }
    } catch {
      // Keep the raw string value.
    }
    return quote(text);
  }
  if (timestampCols.has(col)) {
    return quote(normalizeTimestamp(String(value)));
  }
  return quote(String(value));
}

function normalizeTimestamp(value) {
  if (!value) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString();
}

function quote(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

const tableOrder = [
  "users",
  "sessions",
  "connected_accounts",
  "threads_home_feed_cookies",
  "search_history",
  "posts",
  "lead_analysis",
  "leads",
  "reply_suggestions",
  "search_history_results",
  "user_learning_profiles",
  "search_schedules",
  "search_schedule_runs",
  "local_business_leads",
  "local_lead_search_areas",
  "automation_events",
  "automation_alerts",
  "automation_reply_claims",
  "automation_jobs",
  "reply_outcomes",
];

function readJson(name) {
  const file = path.join(jsonDir, `${name}.json`);
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, "utf8").trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

const profiles = new Map();
for (const row of readJson("profiles")) {
  profiles.set(row.id, row);
}

const statements = [];
const counts = {};

function addRows(table, rows, columns) {
  if (!rows.length) return;
  counts[table] = (counts[table] || 0) + rows.length;
  const colList = columns.map((c) => `"${c}"`).join(", ");
  for (const row of rows) {
    const values = columns.map((col) => sqlValue(row[col], col)).join(", ");
    statements.push(`INSERT OR REPLACE INTO "${table}" (${colList}) VALUES (${values});`);
  }
}

// users <- auth.users + profiles
const authUsers = readJson("auth_users");
const userRows = authUsers.map((row) => {
  const profile = profiles.get(row.id) || {};
  let fullName = profile.full_name || "";
  if (!fullName && row.raw_user_meta_data) {
    try {
      const meta =
        typeof row.raw_user_meta_data === "string"
          ? JSON.parse(row.raw_user_meta_data)
          : row.raw_user_meta_data;
      fullName = meta.full_name || "";
    } catch {
      // ignore malformed metadata
    }
  }
  return {
    id: row.id,
    email: String(row.email || profile.email || "").toLowerCase(),
    password_hash: row.encrypted_password || "",
    full_name: fullName,
    created_at: row.created_at || profile.created_at,
    updated_at: row.updated_at || profile.updated_at,
  };
});
addRows("users", userRows, [
  "id",
  "email",
  "password_hash",
  "full_name",
  "created_at",
  "updated_at",
]);

const dataTables = tableOrder.filter(
  (table) => !["users", "sessions"].includes(table),
);
for (const table of dataTables) {
  const rows = readJson(table);
  if (!rows.length) continue;
  const columns = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  // Ensure column order is consistent across rows.
  const orderedColumns = columns;
  addRows(table, rows, orderedColumns);
}

fs.mkdirSync(path.join(outDir, "chunks"), { recursive: true });
// Clear previous chunks.
for (const file of fs.readdirSync(path.join(outDir, "chunks"))) {
  if (file.endsWith(".sql")) fs.unlinkSync(path.join(outDir, "chunks", file));
}

const header = `-- Generated from Supabase backup ${jsonDir}\n-- Rows: ${JSON.stringify(counts)}\n`;
fs.writeFileSync(path.join(outDir, "d1-data.sql"), header + statements.join("\n") + "\n");

// Split into <= ~90KB chunks for the D1 REST/MCP query endpoint.
const MAX_CHUNK_BYTES = 90_000;
let current = [];
let currentBytes = 0;
let chunkIndex = 0;
const chunks = [];
function flush() {
  if (!current.length) return;
  chunkIndex += 1;
  const name = `${String(chunkIndex).padStart(4, "0")}.sql`;
  const content = current.join("\n") + "\n";
  fs.writeFileSync(path.join(outDir, "chunks", name), content);
  chunks.push({ name, bytes: Buffer.byteLength(content), statements: current.length });
  current = [];
  currentBytes = 0;
}
for (const stmt of statements) {
  const bytes = Buffer.byteLength(stmt) + 1;
  if (currentBytes + bytes > MAX_CHUNK_BYTES && current.length) flush();
  current.push(stmt);
  currentBytes += bytes;
}
flush();

const manifest = {
  source: jsonDir,
  counts,
  statements: statements.length,
  chunks,
};
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(
  `Wrote ${statements.length} statements in ${chunks.length} chunks to ${path.join(outDir, "chunks")}`,
);
console.log("Row counts:", JSON.stringify(counts));
