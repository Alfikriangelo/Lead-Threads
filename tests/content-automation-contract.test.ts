import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  CONTENT_STATUS_LABELS,
  formatLabel,
  formatWibHour,
  pillarLabel,
} from "@/lib/content";

async function read(relativePath: string): Promise<string> {
  return fs.readFile(path.resolve(process.cwd(), relativePath), "utf8");
}

describe("tech content automation contracts", () => {
  it("exposes content label helpers", () => {
    assert.equal(formatWibHour(9), "09:00 WIB");
    assert.equal(formatWibHour(19), "19:00 WIB");
    assert.equal(formatWibHour(25), "01:00 WIB");
    assert.equal(pillarLabel("tips"), "Tips");
    assert.equal(formatLabel("how_to"), "How-to");
    assert.equal(CONTENT_STATUS_LABELS.publishing, "Publishing");
  });

  it("wires Rust content routes and cron separately from lead automation", async () => {
    const api = await read("worker/src/api.rs");
    assert.match(api, /\/api\/content\/settings/);
    assert.match(api, /\/api\/content\/posts\/:id\/approve/);
    assert.match(api, /\/api\/content\/posts\/:id\/publish/);
    assert.match(api, /\/api\/content\/posts\/:id\/insights/);
    assert.match(api, /\/api\/content\/trends\/refresh/);
    assert.match(api, /\/api\/cron\/content/);
    assert.match(api, /\/api\/cron\/schedule/);
    assert.match(api, /\/api\/schedule/);
    const cron = await read("worker/src/routes/cron.rs");
    assert.match(cron, /crate::content::run_scheduled_content/);
    const lib = await read("worker/src/lib.rs");
    assert.match(lib, /mod content;/);
    assert.match(lib, /pub async fn run_scheduled_content/);
  });

  it("keeps content generation guardrails and learned-slot defaults", async () => {
    const content = await read("worker/src/content.rs");
    assert.match(content, /DEFAULT_SLOT_HOURS_WIB: \[i64; 2\] = \[9, 19\]/);
    assert.match(content, /MIN_SLOT_SAMPLES: i64 = 4/);
    assert.match(content, /LEARNED_SLOT_SAMPLES: i64 = 8/);
    assert.match(content, /CONTENT_MAX_CHARS: usize = 500/);
    assert.match(content, /PUBLISH_CATCHUP_MINUTES: i64 = 90/);
    assert.match(content, /fn select_slot_hours/);
    assert.match(content, /fn is_duplicate_content/);
    assert.match(content, /fn is_hard_sell_content/);
    assert.match(content, /PILLARS: \[&str; 5\]/);
    assert.match(content, /FORMATS: \[&str; 5\]/);
    assert.match(content, /ON CONFLICT \(content_post_id, stage\)/);
    assert.match(content, /status = 'publishing', publish_claimed_at/);
    assert.match(content, /content_publish_stale_recovered/);
    assert.match(content, /content_insight_failed/);
    assert.match(content, /content_delete_failed/);
    assert.match(content, /SUPPORTED_TREND_REGIONS: \[&str; 5\] = \["BR", "JP", "TW", "US", "VN"\]/);
  });

  it("adds Meta trends, insights, delete, and app-token helpers", async () => {
    const threads = await read("worker/src/threads.rs");
    assert.match(threads, /threads_manage_insights,threads_delete/);
    assert.match(threads, /pub async fn fetch_threads_trending_topics/);
    assert.match(threads, /pub async fn fetch_threads_post_insights/);
    assert.match(threads, /pub async fn delete_threads_post/);
    assert.match(threads, /pub async fn publish_threads_text/);
    assert.match(threads, /format!\("TH\|/);
    const ai = await read("worker/src/ai.rs");
    assert.match(ai, /pub async fn generate_tech_post/);
    assert.match(ai, /Never use numbered lists/);
    assert.match(ai, /Style examples/);
    assert.match(ai, /do not write full sentences in English/);
  });

  it("keeps generated drafts free of numbered and bulleted lists", async () => {
    const content = await read("worker/src/content.rs");
    assert.match(content, /fn strip_line_list_marker/);
    assert.match(content, /pub fn sanitize_content_text/);
    assert.doesNotMatch(content, /"1\. \{\}\n2\. \{\}\n3\. \{\}"/);
  });

  it("generates drafts with AI only and rejects legacy deterministic fallbacks", async () => {
    const content = await read("worker/src/content.rs");
    assert.doesNotMatch(content, /fn fallback_content/);
    assert.doesNotMatch(content, /"demo-fallback"\.to_string\(\)/);
    assert.match(content, /MAX_AI_DRAFT_ATTEMPTS/);
    assert.match(content, /AI content draft generation failed/);
    assert.match(content, /CONTENT_FALLBACK_UNSUPPORTED/);
    assert.match(content, /let curated = curated_topics\(&schedule\.language\)/);
  });

  it("ships idempotent schema and cron migrations", async () => {
    const schema = await read(
      "supabase/migrations/20270101000001_content_automation.sql",
    );
    for (const table of [
      "content_schedules",
      "content_posts",
      "content_post_insights",
      "content_trends",
    ]) {
      assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS engine\\.${table}`));
    }
    assert.match(schema, /UNIQUE \(user_id, slot_key\)/);
    assert.match(schema, /UNIQUE \(content_post_id, stage\)/);
    const cron = await read(
      "supabase/migrations/20270101000002_content_cron.sql",
    );
    assert.match(cron, /minute-content-automation/);
    assert.match(cron, /\/api\/cron\/content/);
    assert.match(cron, /lead_threads_cron_secret/);
  });

  it("provides content dashboard actions and settings UI", async () => {
    const panel = await read("components/app/ContentAutomationPanel.tsx");
    assert.match(panel, /^"use client";/m);
    assert.match(panel, /\/api\/content\/dashboard/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}`/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/approve/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/publish/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/insights/);
    assert.match(panel, /\/api\/content\/posts\/generate/);
    assert.match(panel, /\/api\/content\/trends\/refresh/);
    assert.match(panel, /\/api\/content\/run/);
    assert.match(panel, /window\.confirm/);
    assert.match(panel, /Learned posting times \(WIB\)/);
    assert.match(panel, /T\+1h/);
    assert.match(panel, /T\+24h/);
    assert.match(panel, /T\+72h/);

    const settingsForm = await read("components/app/ContentSettingsForm.tsx");
    assert.match(settingsForm, /\/api\/content\/settings/);
    assert.match(settingsForm, /autoPublish/);
    assert.match(settingsForm, /Trend region/);

    const page = await read("app/(product)/(workspace)/content/page.tsx");
    assert.match(page, /getContentDashboardData/);
    assert.match(page, /ContentAutomationPanel/);
    const settingsPage = await read("app/(product)/(workspace)/settings/page.tsx");
    assert.match(settingsPage, /tech-content-automation/);
    assert.match(settingsPage, /ContentSettingsForm/);
    const nav = await read("components/app/WorkspaceNav.tsx");
    assert.match(nav, /href: "\/content"/);
    const service = await read("lib/services/content.ts");
    assert.match(service, /isEngineMode\(\)/);
    assert.match(service, /unavailable/);
  });
});
