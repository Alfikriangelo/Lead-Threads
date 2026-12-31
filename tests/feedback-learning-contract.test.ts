import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

async function read(relativePath: string): Promise<string> {
  return fs.readFile(path.resolve(process.cwd(), relativePath), "utf8");
}

describe("feedback-driven learning contracts", () => {
  it("retrains immediately after saving TS feedback without failing persistence", async () => {
    const source = await read("app/api/analysis/[id]/feedback/route.ts");
    const saveIndex = source.indexOf("store.setAnalysisFeedback(");
    const learnIndex = source.indexOf("learnUserPreferences(user.id, { store })");
    assert.ok(saveIndex >= 0, "feedback must be persisted");
    assert.ok(
      learnIndex > saveIndex,
      "learning must run after feedback persistence",
    );
    assert.match(source, /return jsonSuccess\(\{ analysis, learning \}\)/);
    assert.match(source, /Feedback was saved, but learning could not be updated/);
  });

  it("retrains immediately after saving Rust feedback and returns the learning outcome", async () => {
    const source = await read("worker/src/routes/analysis.rs");
    assert.match(source, /learning::learn_user_preferences\(&ctx\.env, &db, &user\.id\)\.await/);
    assert.match(source, /json!\(\{ "analysis": analysis, "learning": learning \}\)/);
    assert.match(source, /result\.to_route_json\(\)/);
    assert.match(source, /Feedback was saved, but learning could not be updated/);
  });

  it("wires learned preferences into Rust planning, scheduled selection, and analysis priority", async () => {
    const search = await read("worker/src/routes/search.rs");
    assert.match(search, /db::get_learning_profile\(&db, user_id\)\.await/);
    assert.match(
      search,
      /crate::ai::plan_search\([\s\S]*?learning_preferences\.as_ref\(\)/,
    );
    assert.match(
      search,
      /select_scheduled_posts\([\s\S]*?preferences,\s*input\.limit,/,
    );
    assert.match(
      search,
      /rank_posts_for_analysis\(&source_posts, keywords, plan, preferences\)/,
    );
    assert.match(
      search,
      /learning::score_learned_preference_text\(&post\.content, preferences\)/,
    );

    const searchPlan = await read("worker/src/search_plan.rs");
    assert.match(searchPlan, /pub fn apply_learned_preferences_to_plan/);
    assert.match(searchPlan, /plan_search_with_rules_and_preferences/);
    assert.match(searchPlan, /if !include_keywords\.is_empty\(\)/);
    assert.match(
      searchPlan,
      /plan_search_with_rules_and_preferences\([\s\S]*?preferences,[\s\S]*?\)/,
    );

    const ai = await read("worker/src/ai.rs");
    assert.match(ai, /crate::learning::planner_learning_context\(preferences\)/);
    assert.match(ai, /apply_learned_preferences_to_plan/);
    assert.match(ai, /"LEARNED_PREFERENCES"/);
  });

  it("uses per-phrase query relevance in Rust connectors", async () => {
    const ckelepel = await read("worker/src/ckelepel.rs");
    assert.match(ckelepel, /pub\(crate\) fn score_query_relevance/);
    assert.match(ckelepel, /pub\(crate\) fn matches_query_keywords/);
    assert.match(
      ckelepel,
      /\.filter\(\|post\| matches_query_keywords\(&post\.content, &cleaned_keywords\)\)/,
    );
    assert.doesNotMatch(ckelepel, /matches_query_terms\(/);
    const connectors = await read("worker/src/connectors.rs");
    assert.match(
      connectors,
      /ckelepel::matches_query_keywords\(&post\.content, &cleaned\)/,
    );
    assert.doesNotMatch(connectors, /collect_query_terms\(/);
  });

  it("surfaces learned causes and signals in the settings UI", async () => {
    const settings = await read("app/(product)/(workspace)/settings/page.tsx");
    assert.match(settings, /normalizeLearnedPreferences\(learningProfile\.preferences\)/);
    assert.match(settings, /Signals from relevant feedback/);
    assert.match(settings, /Downranked from not-relevant feedback/);
    assert.match(settings, /retrains automatically on every Relevant \/ Not relevant/);
    const retrain = await read("components/app/RetrainLearningButton.tsx");
    assert.match(retrain, /normalizeLearnedPreferences\(profile\.preferences\)/);
    assert.match(retrain, /relevanceCauses\.slice\(0, 2\)/);
    assert.match(retrain, /New searches, ranking, analyses, and auto leads/);
  });
});
