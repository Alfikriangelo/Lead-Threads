use serde_json::{json, Value};
use worker::*;

use crate::api::{into_response, json_success, new_id, now_iso, read_json, ApiError, ApiResult};
use crate::auth::{
    clear_session_cookie, create_session, current_user, delete_session,
    find_user_with_secret_by_email, hash_password, is_legacy_password_hash, session_cookie,
    verify_password,
};
use crate::db;
use crate::domain::normalize_email;

const SESSION_MAX_AGE_SECONDS: i64 = 30 * 24 * 60 * 60;

fn body_object(value: &Value) -> Option<&serde_json::Map<String, Value>> {
    value.as_object()
}

fn string_value<'a>(object: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

fn validation(code: &str, message: &str) -> ApiError {
    ApiError::new(code, message, 400)
}

pub async fn signup(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(signup_inner(req, ctx).await))
}

async fn signup_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let body: Value = read_json(req).await?;
    let Some(object) = body_object(&body) else {
        return Err(validation(
            "VALIDATION_ERROR",
            "Please check the form and try again.",
        ));
    };

    let raw_name = string_value(object, "fullName").ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter your full name.")
    })?;
    let full_name = raw_name.trim();
    let name_len = full_name.chars().count();
    if name_len < 2 {
        return Err(validation("VALIDATION_ERROR", "Enter your full name."));
    }
    if name_len > 80 {
        return Err(validation(
            "VALIDATION_ERROR",
            "Keep your name under 80 characters.",
        ));
    }
    if full_name.chars().any(|c| c == '\r' || c == '\n' || c == '\t') {
        return Err(validation(
            "VALIDATION_ERROR",
            "Enter your name on a single line.",
        ));
    }

    let raw_email = string_value(object, "email").ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter a valid email address.")
    })?;
    let email = normalize_email(raw_email).ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter a valid email address.")
    })?;

    let password = string_value(object, "password").ok_or_else(|| {
        validation("VALIDATION_ERROR", "Use at least 8 characters.")
    })?;
    let password_len = password.chars().count();
    if password_len < 8 {
        return Err(validation(
            "VALIDATION_ERROR",
            "Use at least 8 characters.",
        ));
    }
    if password_len > 72 {
        return Err(validation(
            "VALIDATION_ERROR",
            "Keep your password under 72 characters.",
        ));
    }

    if let Some(confirm) = object.get("confirmPassword") {
        let Some(confirm) = confirm.as_str() else {
            return Err(validation(
                "VALIDATION_ERROR",
                "Confirm your password.",
            ));
        };
        if confirm.is_empty() {
            return Err(validation(
                "VALIDATION_ERROR",
                "Confirm your password.",
            ));
        }
        if confirm != password {
            return Err(validation(
                "VALIDATION_ERROR",
                "Passwords do not match.",
            ));
        }
    }

    let env = &ctx.env;
    if find_user_with_secret_by_email(env, &email).await?.is_some() {
        return Err(ApiError::conflict(
            "EMAIL_IN_USE",
            "An account with this email already exists. Try signing in.",
        ));
    }

    let password_hash = hash_password(password).await?;
    let db = env.d1("DB").map_err(ApiError::internal)?;
    let id = new_id();
    let now = now_iso();
    let values = [
        wasm_bindgen::JsValue::from_str(&id),
        wasm_bindgen::JsValue::from_str(&email),
        wasm_bindgen::JsValue::from_str(&password_hash),
        wasm_bindgen::JsValue::from_str(full_name),
        wasm_bindgen::JsValue::from_str(&now),
        wasm_bindgen::JsValue::from_str(&now),
    ];
    let result = db
        .prepare(
            "INSERT INTO users (id, email, password_hash, full_name, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&values)
        .map_err(ApiError::internal)?
        .run()
        .await;
    if let Err(error) = result {
        if error.to_string().contains("UNIQUE") {
            return Err(ApiError::conflict(
                "EMAIL_IN_USE",
                "An account with this email already exists. Try signing in.",
            ));
        }
        return Err(ApiError::internal(error));
    }

    let user = crate::models::User {
        id: id.clone(),
        email,
        full_name: full_name.to_string(),
        created_at: now.clone(),
        updated_at: now,
    };
    let token = create_session(env, &id).await?;
    let cookie = session_cookie(env, &token, SESSION_MAX_AGE_SECONDS);
    let mut response = json_success(json!({ "user": user }), 201);
    let _ = response.headers_mut().append("Set-Cookie", &cookie);
    Ok(response)
}

pub async fn login(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(login_inner(req, ctx).await))
}

async fn login_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    let body: Value = read_json(req).await?;
    let Some(object) = body_object(&body) else {
        return Err(validation(
            "VALIDATION_ERROR",
            "Please check the form and try again.",
        ));
    };
    let raw_email = string_value(object, "email").ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter a valid email address.")
    })?;
    let email = normalize_email(raw_email).ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter a valid email address.")
    })?;
    let password = string_value(object, "password").ok_or_else(|| {
        validation("VALIDATION_ERROR", "Enter your password.")
    })?;
    if password.is_empty() {
        return Err(validation("VALIDATION_ERROR", "Enter your password."));
    }
    if password.chars().count() > 200 {
        return Err(validation("VALIDATION_ERROR", "Password is too long."));
    }

    let env = &ctx.env;
    let Some(user) = find_user_with_secret_by_email(env, &email).await? else {
        return Err(ApiError::new(
            "INVALID_CREDENTIALS",
            "Invalid email or password.",
            401,
        ));
    };
    let valid = verify_password(password, &user.password_hash).await?;
    if !valid {
        return Err(ApiError::new(
            "INVALID_CREDENTIALS",
            "Invalid email or password.",
            401,
        ));
    }
    if is_legacy_password_hash(&user.password_hash) {
        if let Ok(upgraded) = hash_password(password).await {
            if let Ok(db) = env.d1("DB") {
                let _ = db::update_user_password(&db, &user.id, &upgraded).await;
            }
        }
    }

    let token = create_session(env, &user.id).await?;
    let cookie = session_cookie(env, &token, SESSION_MAX_AGE_SECONDS);
    let mut response = json_success(json!({ "user": user.into_user() }), 200);
    let _ = response.headers_mut().append("Set-Cookie", &cookie);
    Ok(response)
}

pub async fn logout(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    Ok(into_response(logout_inner(req, ctx).await))
}

async fn logout_inner(req: Request, ctx: RouteContext<()>) -> ApiResult<Response> {
    delete_session(&req, &ctx.env).await?;
    let cookie = clear_session_cookie(&ctx.env);
    let mut response = json_success(json!({ "signedOut": true }), 200);
    let _ = response.headers_mut().append("Set-Cookie", &cookie);
    Ok(response)
}

pub async fn me(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    let result = async {
        let user = current_user(&req, &ctx.env).await?;
        Ok(json_success(json!({ "user": user }), 200))
    }
    .await;
    Ok(into_response(result))
}

#[allow(dead_code)]
async fn _unused(_db: &worker::D1Database) -> ApiResult<()> {
    let _ = db::get_search_schedule(_db, "").await;
    Ok(())
}
