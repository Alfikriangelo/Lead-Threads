use worker::{EngineDatabase, Env};

use crate::ai::{self, AnalyzeOutput};
use crate::api::{ApiError, ApiResult};
use crate::db;
use crate::models::{Lead, LeadAnalysis, Post, ReplySuggestion};
use crate::reply_quality;

pub async fn save_post_analysis(
    db: &EngineDatabase,
    user_id: &str,
    post: &Post,
    output: &AnalyzeOutput,
) -> ApiResult<LeadAnalysis> {
    let a = &output.analysis;
    db::upsert_analysis(
        db,
        user_id,
        db::AnalysisUpsert {
            post,
            is_relevant: a.is_relevant,
            classification: &a.classification,
            post_intent: Some(a.post_intent.as_str()),
            topics: &a.topics,
            intent: &a.intent,
            business_context: a.business_context.as_deref(),
            requirements: &a.requirements,
            intent_score: a.intent_score,
            relevance_score: a.relevance_score,
            specificity_score: a.specificity_score,
            opportunity_score: a.opportunity_score,
            score: a.score,
            priority: &a.priority,
            explanation: &a.explanation,
            suggested_reply: a.suggested_reply.as_deref(),
            model_provider: &output.model_provider,
            model_name: Some(output.model_name.as_str()),
            prompt_version: Some(output.prompt_version.as_str()),
            goal_match: a.goal_match,
            goal_match_reason: a.goal_match_reason.as_deref(),
            goal_text: a.goal_text.as_deref(),
        },
    )
    .await
}

pub async fn analyze_lead_for_user(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
) -> ApiResult<LeadAnalysis> {
    let Some(lead) = db::get_lead_detail(db, user_id, lead_id).await? else {
        return Err(ApiError::not_found("Lead not found."));
    };
    let learning = db::get_learning_profile(db, user_id).await?;
    let quality = reply_quality::get_reply_quality_prompt_context(db, user_id).await;
    let output = ai::analyze_post(
        env,
        &lead.post.content,
        lead.post.author_identifier.as_deref(),
        lead.post.published_at.as_deref(),
        learning.as_ref().map(|profile| &profile.preferences),
        quality.as_deref(),
        false,
    )
    .await
    .map_err(ai::ai_error_to_api)?;
    save_post_analysis(db, user_id, &lead.post, &output).await
}

/// Mirrors `saveLeadForUser` from `lib/services/leads.ts`.
pub async fn save_lead_for_user(
    db: &EngineDatabase,
    user_id: &str,
    post_id: &str,
    analysis_id: Option<&str>,
) -> ApiResult<Lead> {
    let Some(post) = db::get_post(db, user_id, post_id).await? else {
        return Err(ApiError::not_found(
            "That post could not be found. Run the search again.",
        ));
    };

    let analysis = if let Some(analysis_id) = analysis_id {
        let Some(analysis) = db::get_analysis(db, user_id, analysis_id).await? else {
            return Err(ApiError::not_found(
                "That post or analysis could not be found. Run the search again.",
            ));
        };
        if analysis.post_id != post_id {
            return Err(ApiError::not_found(
                "That post or analysis could not be found. Run the search again.",
            ));
        }
        analysis
    } else {
        match db::get_analysis_by_post(db, user_id, &post.id).await? {
            Some(analysis) => analysis,
            None => {
                let learning = db::get_learning_profile(db, user_id).await?;
                let preferences = learning.as_ref().map(|profile| &profile.preferences);
                let calibrated = crate::learning::calibrate_analysis_with_learning(
                    crate::heuristic::analyze_heuristic(
                        &post.content,
                        post.author_identifier.as_deref(),
                    ),
                    &post.content,
                    preferences,
                );
                let guarded =
                    crate::heuristic::apply_content_aware_guards(calibrated, &post.content);
                let output = AnalyzeOutput {
                    analysis: guarded,
                    model_provider: "demo-heuristic".to_string(),
                    model_name: "heuristic".to_string(),
                    prompt_version: ai::AI_PROMPT_VERSION.to_string(),
                };
                save_post_analysis(db, user_id, &post, &output).await?
            }
        }
    };
    db::create_lead(db, user_id, &post_id, &analysis.id).await
}

pub async fn generate_draft_reply_for_lead(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    lead_id: &str,
    now_ms: Option<f64>,
    deadline_at: Option<f64>,
) -> ApiResult<ReplySuggestion> {
    let Some(lead) = db::get_lead_detail(db, user_id, lead_id).await? else {
        return Err(ApiError::not_found("Lead not found."));
    };
    // Callers may inject a simulated clock; translate the remaining budget onto
    // the real clock used by provider timeout/deadline checks.
    let real_deadline_at = deadline_at.map(|deadline| {
        let current = now_ms.unwrap_or_else(crate::api::now_ms);
        crate::api::now_ms() + (deadline - current).max(0.0)
    });
    let quality = reply_quality::get_reply_quality_prompt_context(db, user_id).await;
    let (content, provider) = ai::generate_reply(
        env,
        &lead.post.content,
        lead.post.author_identifier.as_deref(),
        &lead.analysis,
        quality.as_deref(),
        real_deadline_at,
    )
    .await
    .map_err(ai::ai_error_to_api)?;
    db::create_reply_draft(db, user_id, lead_id, &content, &provider).await
}

pub struct ManualImportResult {
    pub lead_id: String,
    pub post_id: String,
    pub analysis_id: String,
}

#[allow(clippy::too_many_arguments)]
pub async fn import_manual_lead(
    env: &Env,
    db: &EngineDatabase,
    user_id: &str,
    content: &str,
    author: Option<&str>,
    published_at: Option<&str>,
    permalink: Option<&str>,
    retrieved_at: &str,
) -> ApiResult<ManualImportResult> {
    let post = db::upsert_manual_post(
        db,
        user_id,
        content,
        author,
        permalink,
        published_at,
        retrieved_at,
    )
    .await?;
    let learning = db::get_learning_profile(db, user_id).await?;
    let quality = reply_quality::get_reply_quality_prompt_context(db, user_id).await;
    let output = ai::analyze_post(
        env,
        content,
        post.author_identifier.as_deref(),
        post.published_at.as_deref(),
        learning.as_ref().map(|profile| &profile.preferences),
        quality.as_deref(),
        false,
    )
    .await
    .map_err(ai::ai_error_to_api)?;
    let analysis = save_post_analysis(db, user_id, &post, &output).await?;
    let lead = db::create_lead(db, user_id, &post.id, &analysis.id).await?;
    Ok(ManualImportResult {
        lead_id: lead.id,
        post_id: post.id,
        analysis_id: analysis.id,
    })
}
