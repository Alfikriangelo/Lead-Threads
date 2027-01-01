//! Native compatibility runtime for the shared Lead Threads Rust engine.
//!
//! The exported names mirror the subset of the runtime API that the engine
//! uses, with every implementation written in native Rust and backed by
//! Postgres (for the database API) and reqwest/tokio (for outbound HTTP and
//! timers).

use std::collections::HashMap;
use std::error::Error as StdError;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Once, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::BytesMut;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::sync::Mutex;
use tokio_postgres::types::{to_sql_checked, IsNull, ToSql, Type};
use tokio_postgres::{Client, Row};
use tokio_postgres_rustls::MakeRustlsConnect;

pub use url::Url;

// ---------------------------------------------------------------------------
// Error / Result
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Error {
    message: String,
}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl StdError for Error {}

impl From<String> for Error {
    fn from(value: String) -> Self {
        Self::new(value)
    }
}

impl From<&str> for Error {
    fn from(value: &str) -> Self {
        Self::new(value)
    }
}

impl From<serde_json::Error> for Error {
    fn from(value: serde_json::Error) -> Self {
        Self::new(value.to_string())
    }
}

impl From<std::io::Error> for Error {
    fn from(value: std::io::Error) -> Self {
        Self::new(value.to_string())
    }
}

impl From<url::ParseError> for Error {
    fn from(value: url::ParseError) -> Self {
        Self::new(value.to_string())
    }
}

impl From<tokio_postgres::Error> for Error {
    fn from(value: tokio_postgres::Error) -> Self {
        Self::new(value.to_string())
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

// ---------------------------------------------------------------------------
// Console macros
// ---------------------------------------------------------------------------

#[macro_export]
macro_rules! console_error {
    ($($arg:tt)*) => {{
        eprintln!($($arg)*);
    }};
}

#[macro_export]
macro_rules! console_log {
    ($($arg:tt)*) => {{
        println!($($arg)*);
    }};
}

#[macro_export]
macro_rules! console_warn {
    ($($arg:tt)*) => {{
        eprintln!($($arg)*);
    }};
}

// ---------------------------------------------------------------------------
// JsValue / SQL values
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub enum JsValue {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
}

impl JsValue {
    pub fn null() -> Self {
        Self::Null
    }

    pub fn from_str(value: &str) -> Self {
        Self::String(value.to_string())
    }

    pub fn from_f64(value: f64) -> Self {
        Self::Number(value)
    }

    pub fn as_string(&self) -> Option<String> {
        match self {
            Self::String(value) => Some(value.clone()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(value) => Some(*value),
            _ => None,
        }
    }
}

fn other_error(message: impl Into<String>) -> Box<dyn StdError + Sync + Send> {
    Box::new(Error::new(message))
}

fn sql_number_to_i64(value: f64) -> i64 {
    value as i64
}

fn parse_sql_bool(value: &str) -> Option<bool> {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("true")
        || trimmed == "1"
        || trimmed.eq_ignore_ascii_case("t")
    {
        Some(true)
    } else if trimmed.eq_ignore_ascii_case("false")
        || trimmed == "0"
        || trimmed.eq_ignore_ascii_case("f")
    {
        Some(false)
    } else {
        None
    }
}

impl ToSql for JsValue {
    fn to_sql(
        &self,
        ty: &Type,
        out: &mut BytesMut,
    ) -> std::result::Result<IsNull, Box<dyn StdError + Sync + Send>> {
        match self {
            JsValue::Null => Ok(IsNull::Yes),
            JsValue::Bool(value) => match *ty {
                Type::BOOL => value.to_sql(ty, out),
                Type::INT2 => (if *value { 1i16 } else { 0i16 }).to_sql(ty, out),
                Type::INT4 => (if *value { 1i32 } else { 0i32 }).to_sql(ty, out),
                Type::INT8 => (if *value { 1i64 } else { 0i64 }).to_sql(ty, out),
                Type::FLOAT4 => (if *value { 1.0f32 } else { 0.0f32 }).to_sql(ty, out),
                Type::FLOAT8 => (if *value { 1.0f64 } else { 0.0f64 }).to_sql(ty, out),
                Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => {
                    if *value {
                        "true".to_sql(ty, out)
                    } else {
                        "false".to_sql(ty, out)
                    }
                }
                _ => Err(other_error(format!(
                    "cannot bind boolean to Postgres type {}",
                    ty.name()
                ))),
            },
            JsValue::Number(value) => match *ty {
                Type::INT2 => (sql_number_to_i64(*value) as i16).to_sql(ty, out),
                Type::INT4 => (sql_number_to_i64(*value) as i32).to_sql(ty, out),
                Type::INT8 => sql_number_to_i64(*value).to_sql(ty, out),
                Type::FLOAT4 => (*value as f32).to_sql(ty, out),
                Type::FLOAT8 => value.to_sql(ty, out),
                Type::BOOL => (*value != 0.0).to_sql(ty, out),
                Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => {
                    let text = if value.fract() == 0.0 && value.abs() < 9e15 {
                        format!("{}", *value as i64)
                    } else {
                        value.to_string()
                    };
                    text.to_sql(ty, out)
                }
                _ => Err(other_error(format!(
                    "cannot bind number to Postgres type {}",
                    ty.name()
                ))),
            },
            JsValue::String(value) => match *ty {
                Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => {
                    value.to_sql(ty, out)
                }
                Type::INT2 => value
                    .parse::<i16>()
                    .map_err(|e| other_error(e.to_string()))?
                    .to_sql(ty, out),
                Type::INT4 => value
                    .parse::<i32>()
                    .map_err(|e| other_error(e.to_string()))?
                    .to_sql(ty, out),
                Type::INT8 => value
                    .parse::<i64>()
                    .map_err(|e| other_error(e.to_string()))?
                    .to_sql(ty, out),
                Type::FLOAT4 => value
                    .parse::<f32>()
                    .map_err(|e| other_error(e.to_string()))?
                    .to_sql(ty, out),
                Type::FLOAT8 => value
                    .parse::<f64>()
                    .map_err(|e| other_error(e.to_string()))?
                    .to_sql(ty, out),
                Type::BOOL => parse_sql_bool(value)
                    .ok_or_else(|| other_error(format!("invalid boolean literal: {value}")))?
                    .to_sql(ty, out),
                Type::JSON | Type::JSONB => {
                    let parsed: Value = serde_json::from_str(value)
                        .unwrap_or_else(|_| Value::String(value.clone()));
                    parsed.to_sql(ty, out)
                }
                _ => Err(other_error(format!(
                    "cannot bind string to Postgres type {}",
                    ty.name()
                ))),
            },
        }
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }

    to_sql_checked!();
}

// ---------------------------------------------------------------------------
// Headers / Method / Request / Response
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Method {
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Options,
    Head,
    Other(String),
}

impl Method {
    pub fn from_str(value: &str) -> Self {
        match value.trim().to_ascii_uppercase().as_str() {
            "GET" => Self::Get,
            "POST" => Self::Post,
            "PUT" => Self::Put,
            "PATCH" => Self::Patch,
            "DELETE" => Self::Delete,
            "OPTIONS" => Self::Options,
            "HEAD" => Self::Head,
            other => Self::Other(other.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Put => "PUT",
            Self::Patch => "PATCH",
            Self::Delete => "DELETE",
            Self::Options => "OPTIONS",
            Self::Head => "HEAD",
            Self::Other(value) => value.as_str(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Headers {
    entries: Vec<(String, String)>,
}

impl Headers {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, name: &str) -> Result<Option<String>> {
        let values: Vec<&str> = self
            .entries
            .iter()
            .filter(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
            .collect();
        if values.is_empty() {
            Ok(None)
        } else if values.len() == 1 {
            Ok(Some(values[0].to_string()))
        } else {
            Ok(Some(values.join(", ")))
        }
    }

    pub fn set(&mut self, name: &str, value: &str) -> Result<()> {
        self.entries.retain(|(key, _)| !key.eq_ignore_ascii_case(name));
        self.entries.push((name.to_string(), value.to_string()));
        Ok(())
    }

    pub fn append(&mut self, name: &str, value: &str) -> Result<()> {
        self.entries.push((name.to_string(), value.to_string()));
        Ok(())
    }

    pub fn delete(&mut self, name: &str) -> Result<()> {
        self.entries.retain(|(key, _)| !key.eq_ignore_ascii_case(name));
        Ok(())
    }

    pub fn has(&self, name: &str) -> bool {
        self.entries
            .iter()
            .any(|(key, _)| key.eq_ignore_ascii_case(name))
    }

    pub fn entries(&self) -> &[(String, String)] {
        &self.entries
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.entries
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
    }
}

#[derive(Debug, Clone)]
pub struct Request {
    method: Method,
    url: Url,
    headers: Headers,
    body: Vec<u8>,
}

impl Request {
    pub fn new(method: Method, url: Url, headers: Headers, body: Vec<u8>) -> Self {
        Self {
            method,
            url,
            headers,
            body,
        }
    }

    pub fn from_parts(
        method: &str,
        url: &str,
        headers: Headers,
        body: Vec<u8>,
    ) -> Result<Self> {
        let parsed = Url::parse(url)?;
        Ok(Self::new(Method::from_str(method), parsed, headers, body))
    }

    pub fn method(&self) -> Method {
        self.method.clone()
    }

    pub fn url(&self) -> Result<Url> {
        Ok(self.url.clone())
    }

    pub fn headers(&self) -> &Headers {
        &self.headers
    }

    pub fn headers_mut(&mut self) -> &mut Headers {
        &mut self.headers
    }

    pub fn body(&self) -> &[u8] {
        &self.body
    }

    pub async fn text(&mut self) -> Result<String> {
        String::from_utf8(self.body.clone()).map_err(|error| Error::new(error.to_string()))
    }

    pub async fn bytes(&mut self) -> Result<Vec<u8>> {
        Ok(self.body.clone())
    }
}

#[derive(Debug, Clone)]
pub struct Response {
    status: u16,
    headers: Headers,
    body: Vec<u8>,
}

impl Response {
    pub fn builder() -> ResponseBuilder {
        ResponseBuilder {
            status: 200,
            headers: Headers::new(),
        }
    }

    pub fn from_json<T: Serialize>(value: &T) -> Result<Self> {
        Response::builder().from_json(value)
    }

    pub fn error(message: impl AsRef<str>, status: u16) -> Result<Self> {
        let mut headers = Headers::new();
        headers.set("content-type", "text/plain; charset=utf-8")?;
        Ok(Self {
            status,
            headers,
            body: message.as_ref().as_bytes().to_vec(),
        })
    }

    pub fn status_code(&self) -> u16 {
        self.status
    }

    pub fn headers(&self) -> &Headers {
        &self.headers
    }

    pub fn headers_mut(&mut self) -> &mut Headers {
        &mut self.headers
    }

    pub fn body(&self) -> &[u8] {
        &self.body
    }

    pub fn body_string(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn into_parts(self) -> (u16, Headers, Vec<u8>) {
        (self.status, self.headers, self.body)
    }
}

pub struct ResponseBuilder {
    status: u16,
    headers: Headers,
}

impl ResponseBuilder {
    pub fn with_status(mut self, status: u16) -> Self {
        self.status = status;
        self
    }

    pub fn with_header(mut self, name: &str, value: &str) -> Result<Self> {
        self.headers.set(name, value)?;
        Ok(self)
    }

    pub fn empty(self) -> Response {
        Response {
            status: self.status,
            headers: self.headers,
            body: Vec::new(),
        }
    }

    pub fn from_json<T: Serialize>(mut self, value: &T) -> Result<Response> {
        let body = serde_json::to_vec(value)?;
        self.headers.set("content-type", "application/json; charset=utf-8")?;
        Ok(Response {
            status: self.status,
            headers: self.headers,
            body,
        })
    }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

type BoxFuture = Pin<Box<dyn Future<Output = Result<Response>> + Send>>;
type RouteHandler<D> = Arc<dyn Fn(Request, RouteContext<D>) -> BoxFuture + Send + Sync>;

struct Route<D> {
    method: Method,
    pattern: String,
    segments: Vec<String>,
    handler: RouteHandler<D>,
}

pub struct Router<'a, D = ()> {
    routes: Vec<Route<D>>,
    _marker: std::marker::PhantomData<&'a D>,
}

impl<'a, D: Send + Sync + Default + 'static> Router<'a, D> {
    pub fn new() -> Self {
        Self {
            routes: Vec::new(),
            _marker: std::marker::PhantomData,
        }
    }

    fn add<F>(mut self, method: Method, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> BoxFuture + Send + Sync + 'static,
    {
        let segments = split_path(pattern);
        self.routes.push(Route {
            method,
            pattern: pattern.to_string(),
            segments,
            handler: Arc::new(handler),
        });
        self
    }

    fn add_sync<F>(self, method: Method, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        let handler = Arc::new(handler);
        self.add(method, pattern, move |req, ctx| {
            let handler = handler.clone();
            Box::pin(async move { handler(req, ctx) })
        })
    }

    pub fn get<F>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        self.add_sync(Method::Get, pattern, handler)
    }

    pub fn post<F>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        self.add_sync(Method::Post, pattern, handler)
    }

    pub fn put<F>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        self.add_sync(Method::Put, pattern, handler)
    }

    pub fn patch<F>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        self.add_sync(Method::Patch, pattern, handler)
    }

    pub fn delete<F>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Result<Response> + Send + Sync + 'static,
    {
        self.add_sync(Method::Delete, pattern, handler)
    }

    pub fn get_async<F, Fut>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        self.add(
            Method::Get,
            pattern,
            move |req, ctx| Box::pin(handler(req, ctx)),
        )
    }

    pub fn post_async<F, Fut>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        self.add(
            Method::Post,
            pattern,
            move |req, ctx| Box::pin(handler(req, ctx)),
        )
    }

    pub fn put_async<F, Fut>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        self.add(
            Method::Put,
            pattern,
            move |req, ctx| Box::pin(handler(req, ctx)),
        )
    }

    pub fn patch_async<F, Fut>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        self.add(
            Method::Patch,
            pattern,
            move |req, ctx| Box::pin(handler(req, ctx)),
        )
    }

    pub fn delete_async<F, Fut>(self, pattern: &str, handler: F) -> Self
    where
        F: Fn(Request, RouteContext<D>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        self.add(
            Method::Delete,
            pattern,
            move |req, ctx| Box::pin(handler(req, ctx)),
        )
    }

    pub async fn run(self, req: Request, env: Env) -> Result<Response> {
        let path = req.url()?.path().to_string();
        let path_segments = split_path(&path);
        let method = req.method();
        let mut path_matched = false;
        for route in self.routes.iter() {
            if route.segments.len() != path_segments.len() {
                continue;
            }
            let mut params = HashMap::new();
            let mut matched = true;
            for (pattern_seg, path_seg) in route.segments.iter().zip(path_segments.iter()) {
                if let Some(name) = pattern_seg.strip_prefix(':') {
                    params.insert(name.to_string(), path_seg.clone());
                } else if pattern_seg != path_seg {
                    matched = false;
                    break;
                }
            }
            if !matched {
                continue;
            }
            path_matched = true;
            if route.method == method {
                let handler = route.handler.clone();
                let ctx = RouteContext {
                    env,
                    data: D::default(),
                    params,
                };
                return handler(req, ctx).await;
            }
        }
        if path_matched {
            Response::error("Method Not Allowed", 405)
        } else {
            Response::error("Not Found", 404)
        }
    }
}

fn split_path(path: &str) -> Vec<String> {
    path.split('/')
        .filter(|segment| !segment.is_empty())
        .map(percent_decode)
        .collect()
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(decoded) = u8::from_str_radix(hex, 16) {
                out.push(decoded);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub struct RouteContext<D = ()> {
    pub env: Env,
    pub data: D,
    params: HashMap<String, String>,
}

impl<D> RouteContext<D> {
    pub fn param(&self, key: &str) -> Option<&String> {
        self.params.get(key)
    }

    pub fn params(&self) -> &HashMap<String, String> {
        &self.params
    }
}

// ---------------------------------------------------------------------------
// Env / Postgres-backed engine database
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct Env {
    inner: Arc<EnvInner>,
}

struct EnvInner {
    vars: HashMap<String, String>,
    db: OnceLock<EngineDatabase>,
}

impl Env {
    pub fn new(vars: HashMap<String, String>) -> Self {
        Self {
            inner: Arc::new(EnvInner {
                vars,
                db: OnceLock::new(),
            }),
        }
    }

    pub fn from_env() -> Self {
        Self::new(std::env::vars().collect())
    }

    pub fn var(&self, key: &str) -> Result<String> {
        if let Some(value) = self.inner.vars.get(key) {
            return Ok(value.clone());
        }
        std::env::var(key).map_err(|_| Error::new(format!("environment variable {key} is not set")))
    }

    pub fn db(&self) -> Result<EngineDatabase> {
        if let Some(db) = self.inner.db.get() {
            return Ok(db.clone());
        }
        let url = self
            .var("SUPABASE_DB_URL")
            .or_else(|_| self.var("DATABASE_URL"))
            .or_else(|_| self.var("POSTGRES_URL"))
            .or_else(|_| self.var("SUPABASE_DATABASE_URL"))
            .map_err(|_| Error::new("database connection URL is not configured"))?;
        let db = shared_engine_database(&url);
        let _ = self.inner.db.set(db.clone());
        Ok(db)
    }
}

/// Process-global connection cache shared across requests.
///
/// Serverless runtimes create a fresh `Env` per invocation, so caching the
/// database handle inside each `Env` opened a brand-new Postgres connection
/// for every request. Hosted poolers (for example Supavisor session mode)
/// cap concurrent clients far below the request rate, which exhausted the
/// pool and failed unrelated requests with `database connection failed`.
/// Keying on the connection URL lets warm instances reuse one connection
/// while still honoring tests that point `Env::new` at another database.
fn shared_engine_database(url: &str) -> EngineDatabase {
    static SHARED_DBS: OnceLock<std::sync::Mutex<HashMap<String, EngineDatabase>>> =
        OnceLock::new();
    let shared = SHARED_DBS.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    if let Ok(guard) = shared.lock() {
        if let Some(db) = guard.get(url) {
            return db.clone();
        }
    }
    let db = EngineDatabase::new(url.to_string());
    if let Ok(mut guard) = shared.lock() {
        // Keep the first handle created for a URL so all callers share it.
        guard
            .entry(url.to_string())
            .or_insert_with(|| db.clone());
    }
    db
}

struct PgState {
    url: String,
    client: Mutex<Option<Client>>,
}

#[derive(Clone)]
pub struct EngineDatabase {
    state: Arc<PgState>,
}

impl fmt::Debug for EngineDatabase {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EngineDatabase").finish_non_exhaustive()
    }
}

impl EngineDatabase {
    pub fn new(url: String) -> Self {
        Self {
            state: Arc::new(PgState {
                url,
                client: Mutex::new(None),
            }),
        }
    }

    pub fn prepare<T: Into<String>>(&self, sql: T) -> EnginePreparedStatement {
        EnginePreparedStatement {
            db: self.clone(),
            sql: sql.into(),
            params: Vec::new(),
        }
    }

    pub async fn batch(&self, statements: Vec<EnginePreparedStatement>) -> Result<Vec<EngineResult>> {
        let mut guard = self.state.client.lock().await;
        ensure_connected(&self.state, &mut guard).await?;
        let client = guard.as_ref().expect("client connected");
        client.batch_execute("BEGIN").await?;
        let mut results = Vec::with_capacity(statements.len());
        for statement in statements {
            match execute_statement(client, &statement).await {
                Ok(result) => results.push(result),
                Err(error) => {
                    let _ = client.batch_execute("ROLLBACK").await;
                    return Err(error);
                }
            }
        }
        if let Err(error) = client.batch_execute("COMMIT").await {
            let _ = client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        Ok(results)
    }
}

#[derive(Debug, Clone, Default)]
pub struct EngineMeta {
    pub changed_db: Option<bool>,
    pub changes: Option<usize>,
    pub duration: Option<f64>,
    pub last_row_id: Option<i64>,
    pub rows_read: Option<usize>,
    pub rows_written: Option<usize>,
    pub size_after: Option<usize>,
}

#[derive(Debug, Clone, Default)]
pub struct EngineResult {
    rows: Vec<Value>,
    meta: Option<EngineMeta>,
}

impl EngineResult {
    pub fn success(&self) -> bool {
        true
    }

    pub fn error(&self) -> Option<String> {
        None
    }

    pub fn results<T: DeserializeOwned>(&self) -> Result<Vec<T>> {
        self.rows
            .iter()
            .map(|row| serde_json::from_value::<T>(row.clone()).map_err(Error::from))
            .collect()
    }

    pub fn meta(&self) -> Result<Option<EngineMeta>> {
        Ok(self.meta.clone())
    }

    pub fn raw<T: DeserializeOwned>(&self) -> Result<Vec<Vec<T>>> {
        let mut out = Vec::new();
        for row in &self.rows {
            let mut cols = Vec::new();
            if let Some(object) = row.as_object() {
                for value in object.values() {
                    cols.push(serde_json::from_value::<T>(value.clone()).map_err(Error::from)?);
                }
            }
            out.push(cols);
        }
        Ok(out)
    }
}

#[derive(Debug, Clone)]
pub struct EnginePreparedStatement {
    db: EngineDatabase,
    sql: String,
    params: Vec<JsValue>,
}

impl EnginePreparedStatement {
    pub fn bind(&self, values: &[JsValue]) -> Result<Self> {
        let mut next = self.clone();
        next.params = values.to_vec();
        Ok(next)
    }

    pub async fn first<T: DeserializeOwned>(&self, col_name: Option<&str>) -> Result<Option<T>> {
        let result = self.all_inner().await?;
        let Some(row) = result.rows.into_iter().next() else {
            return Ok(None);
        };
        if let Some(col_name) = col_name {
            let value = row
                .get(col_name)
                .cloned()
                .ok_or_else(|| Error::new(format!("column {col_name} not found in row")))?;
            return Ok(Some(serde_json::from_value(value)?));
        }
        Ok(Some(serde_json::from_value(row)?))
    }

    pub async fn all(&self) -> Result<EngineResult> {
        self.all_inner().await
    }

    pub async fn run(&self) -> Result<EngineResult> {
        let mut guard = self.db.state.client.lock().await;
        ensure_connected(&self.db.state, &mut guard).await?;
        let client = guard.as_ref().expect("client connected");
        let translated = translate_sql(&self.sql);
        let params = to_sql_params(&self.params);
        if translated.to_ascii_uppercase().contains("RETURNING") {
            let rows = client.query(translated.as_str(), &params).await?;
            let aliases = extract_aliases(&self.sql);
            let mut values = Vec::with_capacity(rows.len());
            for row in &rows {
                values.push(row_to_json(row, &aliases)?);
            }
            let changes = values.len();
            Ok(EngineResult {
                rows: values,
                meta: Some(EngineMeta {
                    changed_db: Some(changes > 0),
                    changes: Some(changes),
                    ..EngineMeta::default()
                }),
            })
        } else {
            let changes = client.execute(translated.as_str(), &params).await? as usize;
            Ok(EngineResult {
                rows: Vec::new(),
                meta: Some(EngineMeta {
                    changed_db: Some(changes > 0),
                    changes: Some(changes),
                    ..EngineMeta::default()
                }),
            })
        }
    }

    async fn all_inner(&self) -> Result<EngineResult> {
        let mut guard = self.db.state.client.lock().await;
        ensure_connected(&self.db.state, &mut guard).await?;
        let client = guard.as_ref().expect("client connected");
        let translated = translate_sql(&self.sql);
        let params = to_sql_params(&self.params);
        let rows = client.query(translated.as_str(), &params).await?;
        let aliases = extract_aliases(&self.sql);
        let mut values = Vec::with_capacity(rows.len());
        for row in &rows {
            values.push(row_to_json(row, &aliases)?);
        }
        Ok(EngineResult {
            rows: values,
            meta: Some(EngineMeta {
                changed_db: Some(false),
                changes: None,
                rows_read: Some(rows.len()),
                ..EngineMeta::default()
            }),
        })
    }
}

async fn execute_statement(client: &Client, statement: &EnginePreparedStatement) -> Result<EngineResult> {
    let translated = translate_sql(&statement.sql);
    let params = to_sql_params(&statement.params);
    if translated.to_ascii_uppercase().contains("RETURNING") {
        let rows = client.query(translated.as_str(), &params).await?;
        let aliases = extract_aliases(&statement.sql);
        let mut values = Vec::with_capacity(rows.len());
        for row in &rows {
            values.push(row_to_json(row, &aliases)?);
        }
        let changes = values.len();
        Ok(EngineResult {
            rows: values,
            meta: Some(EngineMeta {
                changed_db: Some(changes > 0),
                changes: Some(changes),
                ..EngineMeta::default()
            }),
        })
    } else {
        let changes = client.execute(translated.as_str(), &params).await? as usize;
        Ok(EngineResult {
            rows: Vec::new(),
            meta: Some(EngineMeta {
                changed_db: Some(changes > 0),
                changes: Some(changes),
                ..EngineMeta::default()
            }),
        })
    }
}

fn to_sql_params(params: &[JsValue]) -> Vec<&(dyn ToSql + Sync)> {
    params.iter().map(|value| value as &(dyn ToSql + Sync)).collect()
}

static RUSTLS_INIT: Once = Once::new();

async fn ensure_connected(state: &PgState, slot: &mut Option<Client>) -> Result<()> {
    if let Some(client) = slot.as_ref() {
        if !client.is_closed() {
            return Ok(());
        }
    }
    *slot = None;
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    let mut config: tokio_postgres::Config = state
        .url
        .parse()
        .map_err(|error: tokio_postgres::Error| Error::new(format!("invalid database URL: {error}")))?;
    config.options("-c search_path=engine,public");
    config.application_name("lead-threads-engine");
    config.connect_timeout(Duration::from_secs(15));
    let tls = make_rustls_connector()?;
    let (client, connection) = config.connect(tls).await.map_err(|error| {
        // tokio_postgres collapses server FATAL errors (pool limits, auth,
        // pause) into the opaque Display "db error"; include the source chain
        // so production logs show the real Postgres message.
        let mut message = format!("database connection failed: {error}");
        let mut source = std::error::Error::source(&error);
        while let Some(cause) = source {
            message.push_str(&format!(" | caused by: {cause}"));
            source = cause.source();
        }
        Error::new(message)
    })?;
    tokio::spawn(async move {
        if let Err(error) = connection.await {
            eprintln!("[runtime] Postgres connection error: {error}");
        }
    });
    *slot = Some(client);
    Ok(())
}

fn add_pem_certificates(
    roots: &mut rustls::RootCertStore,
    pem: &[u8],
) -> Result<()> {
    let mut reader = std::io::BufReader::new(pem);
    let mut added = 0usize;
    for certificate in rustls_pemfile::certs(&mut reader) {
        let certificate = certificate
            .map_err(|error| Error::new(format!("invalid database CA certificate: {error}")))?;
        roots
            .add(certificate)
            .map_err(|error| Error::new(format!("invalid database CA certificate: {error}")))?;
        added += 1;
    }
    if added == 0 {
        return Err(Error::new("database CA certificate file contained no certificates"));
    }
    Ok(())
}

fn make_rustls_connector() -> Result<MakeRustlsConnect> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    // Supabase direct database hosts serve a certificate chain rooted in the
    // Supabase Root 2021 CA rather than a public CA. The pooler hostnames use
    // a publicly trusted certificate and are covered by the WebPKI roots.
    add_pem_certificates(
        &mut roots,
        include_bytes!("../certs/supabase-root-2021-ca.pem"),
    )?;
    if let Ok(extra) = std::env::var("SUPABASE_DB_SSL_ROOT_CERT") {
        let value = extra.trim();
        if !value.is_empty() {
            if value.contains("BEGIN CERTIFICATE") {
                add_pem_certificates(&mut roots, value.as_bytes())?;
            } else {
                let bytes = std::fs::read(value).map_err(|error| {
                    Error::new(format!("could not read SUPABASE_DB_SSL_ROOT_CERT: {error}"))
                })?;
                add_pem_certificates(&mut roots, &bytes)?;
            }
        }
    }
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(MakeRustlsConnect::new(config))
}

// ---------------------------------------------------------------------------
// SQL translation and Postgres row conversion
// ---------------------------------------------------------------------------

/// Converts SQLite-style `?` placeholders to Postgres `$n` placeholders while
/// leaving quoted strings, quoted identifiers, and comments untouched.
pub fn translate_sql(sql: &str) -> String {
    let chars: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len() + 16);
    let mut index = 0usize;
    let mut placeholder = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '\'' {
            out.push(ch);
            index += 1;
            while index < chars.len() {
                let c = chars[index];
                out.push(c);
                index += 1;
                if c == '\'' {
                    if index < chars.len() && chars[index] == '\'' {
                        out.push(chars[index]);
                        index += 1;
                    } else {
                        break;
                    }
                }
            }
            continue;
        }
        if ch == '"' {
            out.push(ch);
            index += 1;
            while index < chars.len() {
                let c = chars[index];
                out.push(c);
                index += 1;
                if c == '"' {
                    if index < chars.len() && chars[index] == '"' {
                        out.push(chars[index]);
                        index += 1;
                    } else {
                        break;
                    }
                }
            }
            continue;
        }
        if ch == '-' && index + 1 < chars.len() && chars[index + 1] == '-' {
            while index < chars.len() {
                let c = chars[index];
                out.push(c);
                index += 1;
                if c == '\n' {
                    break;
                }
            }
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '*' {
            out.push('/');
            out.push('*');
            index += 2;
            while index + 1 < chars.len() {
                let c = chars[index];
                out.push(c);
                index += 1;
                if c == '*' && chars[index] == '/' {
                    out.push('/');
                    index += 1;
                    break;
                }
            }
            continue;
        }
        if ch == '?' {
            placeholder += 1;
            out.push('$');
            out.push_str(&placeholder.to_string());
            index += 1;
            continue;
        }
        out.push(ch);
        index += 1;
    }
    out
}

#[derive(Debug, Clone)]
enum SqlToken {
    Ident(String),
    Quoted(String),
    Symbol(char),
}

fn tokenize_sql(sql: &str) -> Vec<SqlToken> {
    let chars: Vec<char> = sql.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        if ch.is_whitespace() {
            index += 1;
            continue;
        }
        if ch == '\'' {
            index += 1;
            while index < chars.len() {
                if chars[index] == '\'' {
                    index += 1;
                    if index < chars.len() && chars[index] == '\'' {
                        index += 1;
                        continue;
                    }
                    break;
                }
                index += 1;
            }
            tokens.push(SqlToken::Symbol('\''));
            continue;
        }
        if ch == '"' {
            let mut value = String::new();
            index += 1;
            while index < chars.len() {
                if chars[index] == '"' {
                    index += 1;
                    if index < chars.len() && chars[index] == '"' {
                        value.push('"');
                        index += 1;
                        continue;
                    }
                    break;
                }
                value.push(chars[index]);
                index += 1;
            }
            tokens.push(SqlToken::Quoted(value));
            continue;
        }
        if ch == '-' && index + 1 < chars.len() && chars[index + 1] == '-' {
            while index < chars.len() {
                let c = chars[index];
                index += 1;
                if c == '\n' {
                    break;
                }
            }
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '*' {
            index += 2;
            while index + 1 < chars.len() {
                if chars[index] == '*' && chars[index + 1] == '/' {
                    index += 2;
                    break;
                }
                index += 1;
            }
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = index;
            index += 1;
            while index < chars.len()
                && (chars[index].is_ascii_alphanumeric() || chars[index] == '_')
            {
                index += 1;
            }
            let word: String = chars[start..index].iter().collect();
            tokens.push(SqlToken::Ident(word));
            continue;
        }
        tokens.push(SqlToken::Symbol(ch));
        index += 1;
    }
    tokens
}

fn extract_aliases(sql: &str) -> HashMap<String, String> {
    let tokens = tokenize_sql(sql);
    let mut aliases = HashMap::new();
    let mut index = 0usize;
    while index < tokens.len() {
        let is_as = matches!(&tokens[index], SqlToken::Ident(word) if word.eq_ignore_ascii_case("as"));
        if is_as && index + 1 < tokens.len() {
            let alias = match &tokens[index + 1] {
                SqlToken::Ident(value) | SqlToken::Quoted(value) => Some(value.clone()),
                _ => None,
            };
            if let Some(alias) = alias {
                if !alias.is_empty() {
                    aliases.insert(alias.to_ascii_lowercase(), alias);
                }
            }
            index += 2;
            continue;
        }
        index += 1;
    }
    aliases
}

fn value_from_column(row: &Row, index: usize) -> Result<Value> {
    let ty = row.columns()[index].type_();
    macro_rules! opt_value {
        ($rust:ty, $map:expr) => {{
            let value: Option<$rust> = row.try_get(index)?;
            match value {
                Some(value) => ($map)(value),
                None => Value::Null,
            }
        }};
    }
    if *ty == Type::BOOL {
        return Ok(opt_value!(bool, Value::Bool));
    }
    if *ty == Type::INT2 {
        return Ok(opt_value!(i16, |value| Value::from(value as i64)));
    }
    if *ty == Type::INT4 {
        return Ok(opt_value!(i32, |value| Value::from(value as i64)));
    }
    if *ty == Type::INT8 {
        return Ok(opt_value!(i64, Value::from));
    }
    if *ty == Type::FLOAT4 {
        return Ok(opt_value!(f32, |value| Value::from(value as f64)));
    }
    if *ty == Type::FLOAT8 {
        return Ok(opt_value!(f64, Value::from));
    }
    if *ty == Type::JSON || *ty == Type::JSONB {
        return Ok(opt_value!(Value, |value| value));
    }
    if matches!(
        *ty,
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN
    ) {
        return Ok(opt_value!(String, Value::String));
    }
    Err(Error::new(format!(
        "unsupported Postgres column type {}",
        ty.name()
    )))
}

fn row_to_json(row: &Row, aliases: &HashMap<String, String>) -> Result<Value> {
    let mut object = Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        let raw_name = column.name();
        let name = aliases
            .get(&raw_name.to_ascii_lowercase())
            .cloned()
            .unwrap_or_else(|| raw_name.to_string());
        let value = value_from_column(row, index)?;
        object.insert(name, value);
    }
    Ok(Value::Object(object))
}

// ---------------------------------------------------------------------------
// Delay
// ---------------------------------------------------------------------------

pub struct Delay(Pin<Box<tokio::time::Sleep>>);

impl From<Duration> for Delay {
    fn from(duration: Duration) -> Self {
        Self(Box::pin(tokio::time::sleep(duration)))
    }
}

impl Future for Delay {
    type Output = ();

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        self.0.as_mut().poll(cx)
    }
}
