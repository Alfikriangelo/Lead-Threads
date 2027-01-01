import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  CONTENT_STATUS_LABELS,
  formatLabel,
  formatWibHour,
  pillarLabel,
  qualityIndicator,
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
    assert.equal(CONTENT_STATUS_LABELS.needs_review, "Needs review");
    assert.equal(CONTENT_STATUS_LABELS.scheduled, "Scheduled");
    assert.match(pillarLabel("practical_tips"), /Practical/);
    assert.match(formatLabel("mini_tutorial"), /tutorial/i);
    assert.equal(qualityIndicator(92).tone, "green");
    assert.equal(qualityIndicator(84).tone, "blue");
    assert.equal(qualityIndicator(74).tone, "yellow");
    assert.equal(qualityIndicator(40).tone, "red");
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
    const contentAi = await read("worker/src/content_ai.rs");
    assert.doesNotMatch(content, /fn fallback_content/);
    assert.doesNotMatch(content, /"demo-fallback"\.to_string\(\)/);
    assert.match(content, /MAX_AI_DRAFT_ATTEMPTS/);
    assert.match(contentAi, /AI content draft generation failed/);
    assert.match(content, /CONTENT_FALLBACK_UNSUPPORTED/);
    assert.match(content, /let curated = curated_topics\(&schedule\.language\)/);
  });

  it("implements the PRD AI Content Intelligence pipeline and endpoints", async () => {
    const api = await read("worker/src/api.rs");
    for (const route of [
      "/api/content/analyze-topic",
      "/api/content/generate-angles",
      "/api/content/generate-brief",
      "/api/content/generate",
      "/api/content/review",
      "/api/content/revise",
      "/api/content/check-duplicate",
      "/api/content/generations",
      "/api/content/history",
      "/api/content/insights",
      "/api/content/posts/:id/regenerate",
      "/api/content/posts/:id/change-angle",
      "/api/content/posts/:id/change-hook",
      "/api/content/:id",
    ]) {
      assert.ok(api.includes(route), `missing route ${route}`);
    }
    const contentAi = await read("worker/src/content_ai.rs");
    assert.match(contentAi, /QUALITY_PUBLISH_THRESHOLD: f64 = 80\.0/);
    assert.match(contentAi, /MAX_AUTOMATIC_REVISIONS: i64 = 2/);
    assert.match(contentAi, /pub fn weighted_quality_score/);
    assert.match(contentAi, /pub fn validate_content_brief/);
    assert.match(contentAi, /pub async fn run_content_pipeline/);
    assert.match(contentAi, /pub async fn run_hook_change_pipeline/);
    assert.match(contentAi, /pub fn detect_duplicates/);
    assert.match(contentAi, /fn start_generation_run/);
    assert.match(contentAi, /content_generations/);
    assert.match(contentAi, /estimated_cost_usd/);
    const prompts = await read("worker/src/content_prompts.rs");
    assert.match(prompts, /PROMPT_VERSION: &str = "v1\.0"/);
    assert.match(prompts, /topic_analysis_system_prompt/);
    assert.match(prompts, /angles_system_prompt/);
    assert.match(prompts, /brief_system_prompt/);
    assert.match(prompts, /reviewer_system_prompt/);
    assert.match(prompts, /Never use numbered lists/);
    assert.match(prompts, /Never invent breaking news/);
    const ai = await read("worker/src/ai.rs");
    assert.match(ai, /ANALYSIS_MODEL/);
    assert.match(ai, /STRATEGY_MODEL/);
    assert.match(ai, /WRITER_MODEL/);
    assert.match(ai, /REVIEWER_MODEL/);
    assert.match(contentAi, /AI_INPUT_COST_PER_1M_USD/);
    assert.match(contentAi, /AI_OUTPUT_COST_PER_1M_USD/);
    const settings = await read("worker/src/content.rs");
    assert.match(settings, /language: "id"\.to_string\(\)/);
    assert.match(settings, /human_approval: true/);
    assert.match(settings, /max_revision: 2/);
    assert.match(settings, /compute_content_insights/);
  });

  it("ships the content intelligence migration with PRD tables and defaults", async () => {
    const migration = await read(
      "supabase/migrations/20270101000003_content_intelligence.sql",
    );
    for (const table of [
      "content_generations",
      "content_briefs",
      "content_reviews",
    ]) {
      assert.match(
        migration,
        new RegExp(`CREATE TABLE IF NOT EXISTS engine\\.${table}`),
      );
    }
    assert.match(migration, /UNIQUE \(user_id, request_id\)/);
    assert.match(migration, /content_generations_user_running_idx/);
    assert.match(migration, /ADD COLUMN IF NOT EXISTS quality_score/);
    assert.match(migration, /ADD COLUMN IF NOT EXISTS human_approval/);
    assert.match(migration, /max_revision INTEGER NOT NULL DEFAULT 2/);
    assert.match(migration, /ALTER COLUMN language SET DEFAULT 'id'/);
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
    assert.match(panel, /qualityIndicator/);
    assert.match(panel, /Content brief/);
    assert.match(panel, /Quality score/);
    assert.match(panel, /Duplicate info/);
    assert.match(panel, /Change angle/);
    assert.match(panel, /Change hook/);
    assert.match(panel, /Regenerate/);
    assert.match(panel, /Generation success/);
    assert.match(panel, /Avg quality/);
    assert.match(panel, /non-causal/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/regenerate/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/change-angle/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/change-hook/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}`/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/approve/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/publish/);
    assert.match(panel, /\/api\/content\/posts\/\$\{post\.id\}\/insights/);
    assert.match(panel, /\/api\/content\/posts\/generate/);
    assert.match(panel, /\/api\/content\/generations\?requestId=/);
    assert.match(panel, /Generating content angles/);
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
    assert.match(settingsForm, /humanApproval/);
    assert.match(settingsForm, /autoRevision/);
    assert.match(settingsForm, /maxRevision/);
    assert.match(settingsForm, /duplicateDetection/);
    assert.match(settingsForm, /maxCharacters/);
    assert.match(settingsForm, /primaryAudience/);
    assert.match(settingsForm, /secondaryAudience/);
    assert.match(settingsForm, /writingPersonality/);
    assert.match(settingsForm, /writingStyle/);
    assert.match(settingsForm, /technicalDepth/);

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
