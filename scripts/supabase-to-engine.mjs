#!/usr/bin/env node
/**
 * Converts the JSON backup exported from Supabase (by
 * scripts/backup-supabase.ps1) into Postgres INSERT statements for the shared
 * Rust engine schema (`engine`).
 *
 * Usage:
 *   node scripts/supabase-to-engine.mjs <backupJsonDir> <outFile>
 *
 * Writes an idempotent SQL file that can be applied with psql, e.g.:
 *   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction \
 *     -f backups/<timestamp>/engine/engine-data.sql
 */
import fs from "node:fs";
import path from "node:path";

const jsonDir = process.argv[2];
const outFile = process.argv[3];
if (!jsonDir || !outFile) {
  console.error(
    "usage: node scripts/supabase-to-engine.mjs <backupJsonDir> <outFile>",
  );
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
]);

function quote(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

function normalizeTimestamp(value) {
  if (!value) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString();
}

function sqlValue(value, col) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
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

const ROWS_PER_INSERT = 200;

function addRows(table, rows, columns) {
  if (!rows.length) return;
  counts[table] = (counts[table] || 0) + rows.length;
  const colList = columns.map((c) => `"${c}"`).join(", ");
  for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
    const chunk = rows.slice(start, start + ROWS_PER_INSERT);
    const tuples = chunk.map((row) => {
      const values = columns.map((col) => sqlValue(row[col], col)).join(", ");
      return `(${values})`;
    });
    statements.push(
      `INSERT INTO engine."${table}" (${colList}) VALUES\n${tuples.join(",\n")}\nON CONFLICT DO NOTHING;`,
    );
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
  addRows(table, rows, columns);
}

const header = `-- Generated from Supabase backup ${jsonDir.replace(/\\/g, "/")}\n-- Rows: ${JSON.stringify(counts)}\n`;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, header + statements.join("\n") + "\n");
console.log(
  `Wrote ${statements.length} multi-row statements (${Object.values(counts).reduce((a, b) => a + b, 0)} rows) to ${outFile}`,
);
console.log("Row counts:", JSON.stringify(counts));
