use worker::*;

use crate::api::{into_response, ApiError, ApiResult};
use crate::auth::current_user;
use crate::crypto::safe_equal;
use crate::db;
use crate::threads::{
    build_threads_authorize_url, env_text, exchange_threads_code, fetch_threads_profile,
    get_site_url, is_cookie_secure, is_threads_configured, verify_threads_oauth_state,
};

pub const THREADS_STATE_COOKIE: &str = "tlf_threads_state";
pub const THREADS_STATE_PATH: &str = "/api/auth/threads";

fn cookie_value(req: &Request, name: &str) -> Option<String> {
    let raw = req
        .headers()
        .get("Cookie")
        .ok()
        .flatten()
        .unwrap_or_default();
    for part in raw.split(';') {
        if let Some((key, value)) = part.trim().split_once('=') {
            if key.trim() == name {
                return Some(value.trim().to_string());
            }
        }
    }
    None
}

/// Reads a raw query parameter without trimming or dropping empty values,
/// matching `URLSearchParams.get`.
fn raw_query_value(req: &Request, key: &str) -> Option<String> {
    let url = req.url().ok()?;
    url.query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.to_string())
}

fn state_cookie(env: &Env, value: &str, max_age: i64) -> String {
    let secure = if is_cookie_secure(env) {
        "; Secure"
    } else {
        ""
    };
    format!(
        "{THREADS_STATE_COOKIE}={value}; Path={THREADS_STATE_PATH}; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"
    )
}

fn request_base_url(req: &Request, env: &Env) -> Url {
    // When the Worker is reached through the frontend rewrite, `req.url()` is
    // the Worker origin. Browser redirects must return to the frontend origin.
    if let Some(origin) = env_text(env, "APP_ORIGIN").or_else(|| env_text(env, "NEXT_PUBLIC_SITE_URL")) {
        if let Ok(url) = Url::parse(&origin) {
            return url;
        }
    }
    if let Ok(url) = req.url() {
        return url;
    }
    Url::parse(&get_site_url(env))
        .unwrap_or_else(|_| Url::parse("https://threadsleadfinder.com/").expect("valid URL"))
}

fn redirect_to_path(
    req: &Request,
    env: &Env,
    path: &str,
    params: &[(&str, &str)],
) -> ApiResult<Response> {
    let mut target = request_base_url(req, env);
    target.set_path(path);
    target.set_query(None);
    target.set_fragment(None);
    {
        let mut pairs = target.query_pairs_mut();
        for (key, value) in params {
            pairs.append_pair(key, value);
        }
    }
    redirect_to_url(target.as_str())
}

fn redirect_to_url(location: &str) -> ApiResult<Response> {
    let builder = Response::builder()
        .with_status(307)
        .with_header("Location", location)
        .map_err(ApiError::internal)?;
    Ok(builder.empty())
}

fn settings_redirect(req: &Request, env: &Env, status: &str) -> ApiResult<Response> {
    redirect_to_path(req, env, "/settings", &[("threads", status)])
}

fn login_redirect(req: &Request, env: &Env) -> ApiResult<Response> {
    redirect_to_path(req, env, "/login", &[("next", "/settings")])
}

fn clear_state_cookie(response: &mut Response, env: &Env) -> ApiResult<()> {
    response
        .headers_mut()
        .append("Set-Cookie", &state_cookie(env, "", 0))
        .map_err(ApiError::internal)
}

fn cleared_redirect(
    req: &Request,
    env: &Env,
    path: &str,
    params: &[(&str, &str)],
) -> ApiResult<Response> {
    let mut response = redirect_to_path(req, env, path, params)?;
    clear_state_cookie(&mut response, env)?;
    Ok(response)
}

pub async fn start(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(start_inner(req, ctx).await))
}

async fn start_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let env = &ctx.env;
    let Some(user) = current_user(&req, env).await? else {
        return login_redirect(&req, env);
    };
    if !is_threads_configured(env) {
        return settings_redirect(&req, env, "unconfigured");
    }
    let Ok((authorize_url, state)) = build_threads_authorize_url(env, &user.id) else {
        return settings_redirect(&req, env, "unconfigured");
    };
    let mut response = redirect_to_url(&authorize_url)?;
    response
        .headers_mut()
        .append("Set-Cookie", &state_cookie(env, &state, 600))
        .map_err(ApiError::internal)?;
    Ok(response)
}

pub async fn callback(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(callback_inner(req, ctx).await))
}

async fn callback_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let env = &ctx.env;
    let Some(user) = current_user(&req, env).await? else {
        return login_redirect(&req, env);
    };
    if !is_threads_configured(env) {
        return cleared_redirect(&req, env, "/settings", &[("threads", "unconfigured")]);
    }
    if raw_query_value(&req, "error")
        .map(|value| !value.is_empty())
        .unwrap_or(false)
    {
        return cleared_redirect(&req, env, "/settings", &[("threads", "denied")]);
    }

    let code = raw_query_value(&req, "code").filter(|value| !value.is_empty());
    let state = raw_query_value(&req, "state").filter(|value| !value.is_empty());
    let state_cookie_value = cookie_value(&req, THREADS_STATE_COOKIE).filter(|v| !v.is_empty());

    let (Some(code), Some(state), Some(state_cookie_value)) = (code, state, state_cookie_value)
    else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "state")]);
    };
    if !safe_equal(&state, &state_cookie_value)
        || !verify_threads_oauth_state(&state, &user.id, env)
    {
        return cleared_redirect(&req, env, "/settings", &[("threads", "state")]);
    }

    // Any failure past state validation maps to the token error page so raw
    // provider payloads or token material are never surfaced.
    let token_result = exchange_threads_code(env, &code).await;
    let Ok((access_token, expires_at)) = token_result else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "token")]);
    };
    let profile_result = fetch_threads_profile(&access_token).await;
    let Ok((provider_user_id, username)) = profile_result else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "token")]);
    };
    let Some(encryption_key) = crate::threads::get_threads_config(env).encryption_key else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "unconfigured")]);
    };
    let Ok(encrypted) = crate::crypto::encrypt_secret(&access_token, &encryption_key) else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "token")]);
    };
    let Ok(db) = env.db() else {
        return cleared_redirect(&req, env, "/settings", &[("threads", "token")]);
    };
    if db::save_connection(
        &db,
        &user.id,
        "threads",
        &provider_user_id,
        &username,
        &encrypted,
        Some(&expires_at),
    )
    .await
    .is_err()
    {
        return cleared_redirect(&req, env, "/settings", &[("threads", "token")]);
    }
    cleared_redirect(&req, env, "/settings", &[("threads", "connected")])
}

// ---------------------------------------------------------------------------
// /api/auth/confirm
// ---------------------------------------------------------------------------

pub fn safe_next_path(value: Option<&str>) -> String {
    safe_next_path_with_fallback(value, "/dashboard")
}

pub fn safe_next_path_with_fallback(value: Option<&str>, fallback: &str) -> String {
    let Some(raw) = value else {
        return fallback.to_string();
    };
    let next = raw.trim();
    if !next.starts_with('/') {
        return fallback.to_string();
    }
    if next.starts_with("//") || next.starts_with("/\\") {
        return fallback.to_string();
    }
    if next.contains('\\') || next.contains('\r') || next.contains('\n') || next.contains('\t') {
        return fallback.to_string();
    }
    if next.starts_with("/api/") {
        return fallback.to_string();
    }
    for prefix in ["/login", "/register", "/request-demo"] {
        if let Some(rest) = next.strip_prefix(prefix) {
            if rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#')
            {
                return fallback.to_string();
            }
        }
    }
    next.to_string()
}

/// Mirrors `getAppMode()` in `lib/env.ts`.
fn app_mode_is_supabase(env: &Env) -> bool {
    if let Some(mode) = env_text(env, "APP_MODE") {
        if mode.eq_ignore_ascii_case("demo") {
            return false;
        }
    }
    let url = env_text(env, "SUPABASE_URL").or_else(|| env_text(env, "NEXT_PUBLIC_SUPABASE_URL"));
    let key = env_text(env, "SUPABASE_ANON_KEY")
        .or_else(|| env_text(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY"));
    url.is_some() && key.is_some()
}

pub async fn confirm(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(confirm_inner(req, ctx).await))
}

async fn confirm_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let env = &ctx.env;
    let next = safe_next_path(raw_query_value(&req, "next").as_deref());
    let mut target = request_base_url(&req, env);
    // Resolve `next` (always root-relative after safe_next_path) against the
    // request origin, matching `new URL(next, request.url)`.
    let origin = {
        let mut base = target.clone();
        base.set_path("/");
        base.set_query(None);
        base.set_fragment(None);
        base
    };
    let destination = origin
        .join(&next)
        .map(|url| url.to_string())
        .unwrap_or_else(|_| {
            target.set_path("/dashboard");
            target.set_query(None);
            target.to_string()
        });
    if !app_mode_is_supabase(env) {
        return redirect_to_url(&destination);
    }
    // The Rust engine stores auth in its own schema, not Supabase; a Supabase-mode confirmation
    // link cannot be exchanged here, so mirror the failed-confirmation path.
    redirect_to_path(&req, env, "/login", &[("error", "confirm")])
}
