# Threads Lead Finder

Next.js (App Router) SaaS app for **Threads Lead Finder**: find people on
Threads asking for a website, online store, or web app, analyze their posts
with AI, and manage the best ones as leads. The repo also keeps the public
product landing page (`/`), which explains the features with animated
showcase visuals and an "Open the app" path, and the public Privacy Policy
(`/privacy-policy`).

Built from `Threads_Lead_Finder_PRD_v2.0.md` (FR-001 to FR-052) and extended
to `Threads_Lead_Finder_PRD_v2.2.md` (multi-keyword search, search history API
and page, data-source status and disconnect APIs, lead analyze and
reply-suggestion endpoints, API response envelopes, prompt-injection
hardening, and the fail-closed third-party connector adapter).

## Features

- **Accounts and workspaces.** Email/password registration and login, signed
  sessions, profile name, sign out, and private per-user data.
- **Two storage modes.** Supabase (Auth + PostgreSQL with row level security)
  in production, or a file-backed local demo mode for evaluation.
- **Data sources.** Manual post import and live Threads keyword search through
  the self-hosted `ckelepel-threads` connector behind a fail-closed feature
  gate. The official Meta Threads API connector stays in the codebase as an
  optional integration that is disabled by default.
- **Optional Meta Threads OAuth.** When an operator explicitly enables the
  Meta API connector, it supports start, callback, state validation,
  long-lived token exchange, profile lookup, encrypted token storage, expiry
  tracking, and disconnect with best-effort revocation. It is hidden and
  rejected with `SOURCE_DISABLED` while `THREADS_META_API_ENABLED` is not
  `true`.
- **AI lead analysis.** Seven categories, universal author intent
  (`needs_service`, `hiring`, `offering_service`, `discussion`, `other`),
  topic tags, buying intent, four scores (intent, relevance, specificity,
  opportunity), priority (High/Medium/Low), business context, requirements,
  explanation, and relevant / not relevant feedback. Indonesian, English, and
  other languages are analyzed by meaning, not English-only keyword matching;
  reply drafts follow the post's language. Uses Adaption when
  `ADAPTION_API_KEY` is set, else Groq when `GROQ_API_KEY` is set, otherwise
  a deterministic local analyzer that also
  understands common Indonesian and English phrasings. Post text is treated as
  untrusted input, output is validated against a strict JSON schema, retries are
  bounded, and requests time out.
- **Goal search.** Describe what you want to find in natural language (for
  example "saya ingin mencari customer yang butuh website" or "cari info loker
  web developer"). A planner turns the goal into effective source queries plus
  match criteria, runs the search, and filters results by the stored AI intent
  and topic signals. Generated queries and include/exclude criteria mix
  Indonesian and English phrasings even when the goal is written in one
  language, so Indonesian posts are not drowned out by English-only queries.
  Plans now produce up to 20 query variations (default `SEARCH_MAX_KEYWORDS`
  is 20), with a larger query pool in the rules planner so scheduled runs can
  rotate through fresh phrasings. An optional post language filter limits
  results to Indonesian, English, or all languages; when Indonesian or English
  is selected, the planner returns queries in that language. Natural buyer and
  hiring phrasings for website, web app, mobile app, e-commerce, design, and
  general service requests (for example "bikinin website", "webapp", "jasa
  bikin website", "butuh website", "need a website", "need a web app",
  "aplikasi mobile", "mobile app") are included so live Threads search finds
  those posts rather than only noise.
  Optional topic keywords keep the search focused, and concrete niche,
  audience, or location details in the goal (for example "toko kue bandung")
  are preserved in targeted plan queries and criteria instead of being dropped
  behind generic "butuh website" queries. Local connector filtering matches
  each query phrase's meaningful terms (with bilingual topic aliases), so a
  generic word from one query cannot let unrelated posts through. Scheduled goal
  runs rank the fresh candidate pool by query and criteria relevance before
  selecting the requested result limit, so older strong buyer posts are not
  buried by newer noise. If the AI planner is unavailable or returns invalid
  output, a deterministic rules planner with the same bilingual behavior is
  used. The goal and generated plan are stored with search history and shown
  with the results. Results are ordered by post publish date, newest first
  (posts without a valid date go last).
- **Search.** Multi-keyword search (comma or new line separated, up to the
  configured limit), goal-driven search, result limit, optional AI analysis,
  optional post language filter (all languages, Indonesian, or English),
  date filters on all search sources, including quick 24h, 1 week, and
  1 month presets plus custom calendar dates in WIB (Asia/Jakarta), category
  and relevance filters, a result-view AI category filter that supports any
  category or multiple selected categories, partial-result and per-post AI
  failure states, source diagnostics, and saved search history including
  empty, partial, failed, and rate-limited runs. A search fetches a larger
  connector candidate pool (up to 600, three times the requested limit) before
  filtering previously seen and learned-suppressed posts, so limits up to 200
  still return up to 200 fresh matches when enough exist. Sources with cursor
  pagination expose a Load more results button that fetches the next page
  without skipping unconsumed fresh candidates.
- **Lead management.** Save leads from search results or manual import,
  statuses (New, Qualified, Contacted, Converted, Not Interested), notes,
  filters including source, pagination, lead deletion, and re-analysis of a
  saved lead.
- **Local business discovery and map.** Search Google Places API (New) by
  business category and optional city, filter for places without a website or
  with only social links, and save results to a separate Local Leads workspace.
  Each saved lead keeps its name, category, address, phone, website status,
  Google Maps link, coordinates, rating and review count, business status,
  source, and confidence. A Leaflet map with OpenStreetMap tiles plots saved
  leads with website-status markers above a details list with Google Maps,
  call, and remove actions. After a search, panning or zooming the map
  automatically fetches businesses in the current viewport. Fetched viewports
  are cached per query and filter, so revisiting an already loaded area skips
  Google while a new area still fetches even if it contains old saved markers.
  The last map search query and filters are restored after reload. The saved
  leads list can be filtered by website status or searched by name, category,
  address, and phone, and shows six leads per page with full pagination. Local
  leads stay separate from Threads leads and never enter reply automation.
- **Reply drafts.** Generate, edit, save, and copy AI reply suggestions.
  Drafts follow the preferred Threads reply style: a warm greeting tailored to
  the post, a concrete offer based only on the author's stated needs, a
  free demo offer based on their business needs, a casual DM invitation, and a
  final `Portfolio: https://alfikriportfolio.vercel.app/` line. Every draft
  includes the portfolio link exactly once and stays within the 500-character
  Threads reply limit. Drafts are not sent automatically by default. When the
  optional Meta Threads API integration is enabled and a Threads account is
  connected with `threads_content_publish`, you can explicitly confirm Send to
  publish a reply from that account, or turn on auto-send in the scheduled
  automation.
- **Feedback learning.** Relevant and Not relevant feedback updates the
  user's learned preference profile on the 20-minute schedule, gated by a
  feedback fingerprint. Settings shows the active profile counts and last
  trained time, and Retrain now rebuilds the profile immediately so new
  searches and analyses use fresh feedback without waiting for the schedule.
- **Search History page.** Browse all search history records, review keywords,
  source, parameters, status, and error codes, delete one history record
  without touching leads or stored posts, and paginate older records.
- **Dashboard.** Lead stats, distributions by status, priority, and category,
  recent leads, recent searches linked to Search History, quick search, and
  live data-source statuses.
- **Scheduled automation.** Configure a per-user search in Settings that runs
  every 20 minutes, with a goal and/or keywords, source, post language, result
  limit, and optional auto-send of replies to matching leads. The same saved
  goal sentence is used for every scheduled search, and auto-send only targets
  posts found by scheduled searches for that current goal (or keyword set when
  no goal is set), so changing the goal never sends to older-goal posts. Each
  scheduled run rotates the planner query choices deterministically using the
  current 20-minute interval as a seed, so repeated runs explore fresh
  phrasings while still using the same saved goal sentence. Scheduled goal searches keep strict plan filtering so
  auto-send only sees matching posts. Relevant analyzed posts are
  saved as leads automatically, and auto-send publishes from the connected
  Threads account to their post owners only for eligible live posts whose lead
  score is 75 or higher (High priority), up to the configured per-run cap.
  Lower-scoring leads are still saved for manual review. The last run
  timestamp, status, fetched/replied counts, and safe notes appear in Settings.
  A dedicated Automation page in the sidebar shows the current schedule,
  enabled/paused and waiting states, latest run, a Run now action, and the
  complete recorded run history with start time, finish time, duration,
  fetched posts, saved leads, auto-sent replies, notes, and links to the
  matching search results.
- **Settings.** Profile, data sources with live connector statuses and
  disconnect controls, scheduled automation, AI provider status, feedback
  learning with a Retrain now button, privacy links, self-service workspace
  data deletion, and account deletion instructions.
- **Consistent API envelopes.** Success responses use
  `{ "success": true, "data": ... }` and failures use
  `{ "success": false, "error": { "code", "message", "requestId" } }`.

## Routes

Public pages:

| Route | Description |
| --- | --- |
| `/` | Product landing page with an animated Three.js hero scene, generated illustrations, feature showcase, and "Open the app" links |
| `/privacy-policy` | Canonical Privacy Policy page, public and statically prerendered |
| `/policy` | Legacy alias that renders the same Privacy Policy |
| `/privacy` | 308 redirect to `/privacy-policy` |
| `/robots.txt`, `/sitemap.xml`, `/icon.svg` | Generated metadata routes |

Product pages (all require a signed-in session except auth pages):

| Route | Description |
| --- | --- |
| `/login`, `/request-demo` | Sign in, send a demo request to the owner, or enter the demo workspace when enabled. `/register` redirects to `/request-demo` |
| `/dashboard` | Overview, stats, distributions, recent activity, source statuses, quick search |
| `/search` | Goal search, optional topic keywords, source queries, filters, results, recent search history, manual import |
| `/history` | Full search history with pagination and per-entry delete |
| `/automation` | Scheduled automation status, latest run, Run now, auto-sent post insights (scheduled vs manual-run filter, post/reply details, lead links), and paginated run history with timestamps and links to matching search results |
| `/leads` | Switchable Threads leads and Local business leads views; Threads leads include filters, source filter, and pagination, while Local business leads shows contacted local leads |
| `/leads/[id]` | Lead detail: post, AI analysis, requirements, re-analysis, notes, status, reply drafts |
| `/local-leads` | Google Maps local business discovery, website and contact-status filters, saved lead details with contacted/uncontacted toggle, and Leaflet map |
| `/settings` | Profile, data sources, 20-minute automation, AI status, privacy and deletion, session |

API routes (all JSON routes use the response envelope above):

- `POST /api/search`
- `GET /api/local-leads`, `POST /api/local-leads/search`, `PATCH/DELETE /api/local-leads/[id]`
- `GET /api/search-history`, `GET /api/search-history/[id]`, `DELETE /api/search-history/[id]`
- `POST /api/search-history/[id]/analyze` (requeue failed or stale post analyses for retry)
- `POST /api/search-history/[id]/process` (bounded, lease-based analysis batch)
- `POST /api/search-history/process` (resumes the next queued or abandoned search history)
- `GET /api/leads`, `POST /api/leads`, `GET/PATCH/DELETE /api/leads/[id]`
- `POST /api/leads/[id]/analyze`
- `POST /api/leads/[id]/reply-suggestion` and compatible alias
  `POST /api/leads/[id]/reply`
- `PATCH /api/replies/[id]`
- `POST /api/analysis/[id]/feedback`
- `POST /api/learning/retrain` (signed-in user rebuilds their learned feedback profile immediately)
- `POST /api/import`
- `PATCH /api/profile`
- `GET/PUT /api/schedule` (per-user scheduled automation configuration)
- `POST /api/schedule/run` (signed-in user runs their saved schedule once immediately)
- `GET/POST /api/cron/learn`, `GET/POST /api/cron/schedule`, `GET/POST /api/cron/process` (cron-secret protected)
- `DELETE /api/workspace/data`
- `GET /api/data-sources`, `POST /api/data-sources/[source]/disconnect`
- Compatible alias `POST /api/connections/threads/disconnect`
- `GET /api/auth/threads`, `GET /api/auth/threads/callback`,
  `GET /api/auth/confirm` (Supabase email links)

Search error codes follow the PRD: `INVALID_SEARCH_REQUEST` (400),
`UNAUTHENTICATED` (401), `SOURCE_NOT_AUTHORIZED` (403), `SOURCE_DISABLED`
(409), `UNSUPPORTED_FILTER` (422), `RATE_LIMITED` (429),
`SOURCE_PROVIDER_ERROR` (502), and `SOURCE_TIMEOUT` (504). The product layout
is marked `noindex`.

## Stack

- Next.js 16 (App Router, Turbopack), React 19, TypeScript
- Tailwind CSS v4 for the product routes, scoped in
  `app/(product)/product.css` (no preflight; landing and policy keep CSS
  Modules and `app/globals.css`)
- Three.js on the landing page
- Supabase (`@supabase/ssr`, `@supabase/supabase-js`) for auth and PostgreSQL
- Groq Chat Completions API for AI classification and reply drafting
- Threads API for OAuth and keyword search
- Google Places API (New) for local business discovery
- Leaflet with OpenStreetMap tiles for the local leads map
- Zod for request and AI output validation
- Self-hosted fonts (Space Grotesk Variable, Geist, Geist Mono); no runtime
  requests to Google Fonts

## Getting started

Requires Node.js 20.9 or newer and npm (the optional third-party connector
package requires Node 22 or newer if installed).

```bash
npm install
cp .env.example .env.local   # fill in what you need (see below)
npm run dev                  # http://localhost:3000
npm run build                # production build
npm start                    # serve the production build
npm run lint                 # ESLint
npm run typecheck            # tsc --noEmit
npm test                     # node:test unit and integration suite
```

### App modes

The mode is detected automatically:

- **Rust engine mode** when `RUST_ENGINE_ENABLED=true` and `APP_MODE` is not
  `demo`. Requests are rewritten to the same-origin Vercel Rust Function
  (`api/engine.rs`) and the app reads and writes through the Rust engine store.
- **Supabase mode** when Rust engine mode is off and `SUPABASE_URL` plus
  `SUPABASE_ANON_KEY` (or the `NEXT_PUBLIC_SUPABASE_*` aliases) are set.
- **Demo mode** when neither is configured. Accounts and workspace data are
  stored in `.data/demo-db.json` (override with `DEMO_DATA_FILE`). This mode is
  for local evaluation only, not production.
- Set `APP_MODE=demo` to force demo mode even when Supabase or the Rust engine
  is configured.

In demo mode, `/login` offers a one-click "Open demo workspace" button that
signs into the shared local workspace, which starts empty and keeps whatever
you add in `.data/demo-db.json`. Public account creation is replaced by the
Request demo form at `/request-demo`, which emails the owner so they can follow
up with each requester. As in Supabase mode, new analysis uses Adaption when `ADAPTION_API_KEY` is set, otherwise Groq
when `GROQ_API_KEY` is set, and the local analyzer when both are empty.

### Environment variables

Copy `.env.example` to `.env.local` and set what you need. Never commit
`.env.local`.

| Variable | Default | Used for |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://threadsleadfinder.com` | `metadataBase`, canonical URLs, Open Graph, JSON-LD, `robots.txt`, `sitemap.xml`, default OAuth redirect |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | empty | Enables Supabase auth and database mode; `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` are accepted as aliases |
| `SUPABASE_SECRET_KEY` / `SUPABASE_DB_URL` | empty | Server/admin use only (applying migrations, admin tasks, and scheduled jobs across users); never exposed to the browser |
| `CRON_SECRET` | empty | Shared secret for `/api/cron/learn`, `/api/cron/schedule`, and `/api/cron/process`; stored in Supabase Vault as `lead_threads_cron_secret` and sent by pg_cron/pg_net as `Authorization: Bearer <CRON_SECRET>` |
| `APP_MODE` | auto | Set `demo` to force the local file-backed workspace |
| `RUST_ENGINE_ENABLED` | empty | Set `true` to use the shared Rust engine on Vercel (`api/engine.rs`) through same-origin `/api/*` rewrites |
| `ADAPTION_API_KEY` | empty | Primary Adaption key; when set, Adaption becomes the active provider for search planning, scoring, analysis, and replies |
| `ADAPTION_API_KEYS` | empty | Optional comma-separated extra Adaption keys tried in order after `ADAPTION_API_KEY` when a key is rate-limited or rejected |
| `ADAPTION_MODEL` | `glm-5.3-flash` | Primary Adaption model used for planning, analysis/scoring, and drafting |
| `ADAPTION_BASE_URL` | `https://api.prod.adaptionlabs.ai` | Adaption API base URL (`/api/v1/chat/completions` is appended) |
| `ADAPTION_FALLBACK_MODELS` | empty | Comma-separated fallback Adaption models tried when every configured key is rate-limited or fails |
| `GROQ_API_KEY` | empty | Fallback provider key used when no Adaption key is configured; when all provider keys are empty the deterministic local analyzer is used |
| `GROQ_API_KEYS` | empty | Optional comma-separated extra Groq keys tried in order after `GROQ_API_KEY` when a key is rate-limited or rejected |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Primary Groq model used when Adaption is not configured |
| `GROQ_FALLBACK_MODELS` | `openai/gpt-oss-120b,qwen/qwen3.8-27b` | Comma-separated fallback models tried in order when every configured Groq key is rate-limited or fails; set empty to disable model fallback |
| `AI_REQUEST_TIMEOUT_MS` | `30000` | Per-request AI timeout in milliseconds, clamped from 1000 to 120000 |
| `AI_ANALYSIS_CAP_PER_SEARCH` | `25` | Maximum posts queued for AI analysis per search, clamped from 1 to 100 |
| `AI_REQUESTS_PER_MIN` | `10` | Client-side AI request budget per minute, clamped from 1 to 120 |
| `AI_TOKEN_BUDGET_PER_MIN` | `7000` | Client-side estimated token budget per minute, clamped from 500 to 200000 |
| `AI_MIN_REQUEST_INTERVAL_MS` | `6000` | Minimum delay between AI requests in milliseconds, clamped from 0 to 60000 |
| `AI_RETRY_BASE_DELAY_MS` | `500` | Base delay for 429 exponential backoff in milliseconds, clamped from 0 to 10000 |
| `AI_FALLBACK_HEURISTIC_ON_429` | `true` | When AI inference fails (rate limit, provider error, timeout, or invalid response), fall back to the labeled local heuristic so every post keeps a relevant/not-relevant classification. Set `false` to return errors so failed analyses stay retryable |
| `SEARCH_MAX_KEYWORDS` | `20` | Maximum keywords and generated goal queries per search, clamped from 1 to 20 |
| `SEARCH_MAX_RESULTS` | `200` | Maximum result limit per search, clamped from 1 to 200 |
| `THREADS_META_API_ENABLED` | `false` | Set `true` to enable the optional official Meta Threads API connector; hidden and disabled by default |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | empty | Optional Meta Threads API OAuth app credentials; used only when `THREADS_META_API_ENABLED=true` and all credentials are present |
| `THREADS_REDIRECT_URI` | `${NEXT_PUBLIC_SITE_URL}/api/auth/threads/callback` | OAuth redirect URI for the optional Meta Threads API connector |
| `THREADS_SCOPES` | `threads_basic,threads_keyword_search,threads_content_publish,threads_read_replies,threads_manage_insights,threads_delete` | Permissions requested during optional Meta OAuth; `threads_content_publish` is required for Send to Threads and tech content posts, `threads_read_replies` checks existing comments before replying, `threads_manage_insights` collects post insights, and `threads_delete` removes app-created content posts. Reconnect Threads after adding scopes |
| `TOKEN_ENCRYPTION_KEY` | empty | 32-byte base64 key for AES-256-GCM encryption of Threads access tokens at rest; required only for the optional Meta connector |
| `THREADS_CKELEPEL_ENABLED` | `false` | Fail-closed flag for the live ckelepel-threads connector; only the exact value `true` opens the first gate |
| `THREADS_CKELEPEL_AUTHORIZATION_STATUS` | `pending` | Must be `approved` for the ckelepel-threads gate to open |
| `THREADS_CKELEPEL_REVIEW_REFERENCE` | empty | Non-empty internal review reference required by the ckelepel gate; never returned in API responses |
| `GOOGLE_MAPS_API` | empty | Server-only key for Google Places API (New) Text Search used by Local Leads; enable billing and Places API (New) in Google Cloud; never exposed to the browser |
| `RESEND_API_KEY` | empty | Recommended server-only Resend API key for demo request emails. Create the Resend account with `DEMO_REQUEST_TO_EMAIL` (or verify a sending domain) so `onboarding@resend.dev` can deliver to the recipient; when set, demo requests send through Resend |
| `DEMO_REQUEST_FROM_EMAIL` | `Threads Lead Finder <onboarding@resend.dev>` | Sender used for Resend demo request emails; use a verified domain address in production |
| `DEMO_REQUEST_TO_EMAIL` | `alfikriwork@gmail.com` | Recipient of public demo request emails; when Resend is not configured, FormSubmit.co delivers to this address after its first-time activation email |
| `DEMO_REQUEST_FORMSUBMIT_TOKEN` | empty | Optional FormSubmit alias token from the activation email; when set, the FormSubmit fallback posts to the alias instead of exposing the recipient email in the endpoint URL. Activate the form from the email first |
| `COOKIE_SECURE` | Vercel: `true`, else `false` | `Secure` flag for the demo session cookie. Leave `false` for local `http://localhost` |
| `DEMO_DATA_FILE` | `.data/demo-db.json` | Optional path override for the demo JSON database |

`NEXT_PUBLIC_SITE_URL` is inlined into prerendered pages, so set it to the
final production origin before `npm run build`. Trailing slashes are stripped.

### Supabase setup

1. Create a Supabase project and copy its project URL and publishable (anon)
   key into `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
2. Apply the migrations in order:

   ```bash
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261223000001_init.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261223000002_v22.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000001_search_history_results.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000002_search_result_analysis_status.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000003_search_goal_and_post_intent.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000004_reply_send_tracking.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000005_analysis_queue_leases.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261224000006_feedback_learning.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261225000001_search_schedules.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261225000002_search_schedule_runs.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261225000003_hourly_pg_cron.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261225000004_reply_send_source.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261226000001_threads_home_feed.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261226000002_queue_pg_cron.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261226000003_analysis_deferred.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261227000001_automation_reliability.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261227000002_threads_community_search.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261227000003_local_business_leads.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261227000004_local_lead_search_areas.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261228000001_local_lead_contacted.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261230000001_unschedule_pg_cron_worker_triggers.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261230000002_engine_schema.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261230000003_reinstate_pg_cron_engine_triggers.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261231000001_twenty_minute_automation.sql
   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql
   ```

   The `20261230000002_engine_schema.sql` migration creates the dedicated
   `engine` schema used by the shared Rust search engine. It defines the
   tables, indexes, defaults, and constraints in Postgres (`TEXT` ISO
   timestamps, `INTEGER` booleans, JSON-as-text arrays) used by the Rust SQL
   and JSON models. The engine connects with `search_path=engine,public`.

   The first migration creates `profiles`, `connected_accounts`,
   `search_history`, `posts`, `lead_analysis`, `leads`, and
   `reply_suggestions`, enables RLS on all of them, adds per-user policies, and
   adds a profile trigger for new auth users. The second v2.2 migration makes
   `posts.author_identifier` and `posts.published_at` nullable, adds
   `posts.retrieved_at`, `lead_analysis.business_context`,
   `lead_analysis.requirements`, `lead_analysis.model_name`,
   `lead_analysis.prompt_version`, `search_history.error_code`, and
   `search_history.completed_at`, and adds the supporting constraints and
   indexes. The third migration adds `search_history_results` (with RLS and
   grants) so each search history entry can reopen its ordered result list,
   including posts that were never saved as leads. The fourth migration adds
   per-result analysis queue state (`analysis_status`, safe error fields,
   `analysis_attempts`, `updated_at`) and backfills existing links as
   `completed` when an analysis exists or `skipped` when analysis was off.
   The fifth migration adds nullable `lead_analysis.post_intent`, normalized
   `lead_analysis.topics`, and the allowed intent check constraint. Existing
   analyses stay valid and fall back to their category and post content when
   matched against a goal. The sixth migration adds nullable
   `reply_suggestions.sent_at` and `reply_suggestions.remote_reply_id` so
   explicit Meta Threads API sends can be recorded; the existing
   `reply_suggestions_own` RLS policy already covers the owning user. The
   seventh migration adds `search_history_results.lease_expires_at` for the
   lease-based analysis queue (requeueing rows stuck in `running`) and
   `posts.seen_in_search_at` so posts returned by a search are never shown
   again in later searches for the same user. The eighth migration adds
   `lead_analysis.feedback_updated_at` and the `user_learning_profiles` table
   with RLS. The ninth migration adds `search_schedules` for the per-user
   scheduled automation configuration and last-run summary, with RLS and an
   `updated_at` trigger. The tenth migration adds `search_schedule_runs` for
   the Automation page history, with RLS, a user/start-time index, and a
   nullable link to `search_history` that is cleared when a history entry is
   deleted. The eleventh migration installs `pg_cron` + `pg_net` and schedules
   the learn/schedule HTTP jobs using the `lead_threads_cron_secret`
   Vault entry. The twelfth migration adds `reply_suggestions.send_source`
   (`manual`, `hourly_automation`, or `manual_automation`) plus an index for
   the Automation page's auto-sent post insights. Existing sent replies keep
   the `manual` default because their original trigger was not stored. The
   thirteenth migration adds the encrypted per-user Threads home-feed cookie
   table and allows the owner-only `threads_home_feed` source. The fourteenth
   adds the minute-level queued-analysis pg_cron worker, the fifteenth adds
   deferred-analysis queue metadata, the sixteenth adds automation
   observability, job, alert, and reply-outcome tables, and the seventeenth
   adds Threads Community ids to posts and schedules. The eighteenth migration
   adds `local_business_leads` with owner-scoped RLS, a unique
   `(user_id, place_id)` constraint for search upserts, and an updated-at
   trigger. The nineteenth migration adds `contacted` and `contacted_at` to
   `local_business_leads` so contacted local businesses can appear in their
   own group on the Leads page without entering Threads reply automation.
   Preserve all migrations; do not replace them. Existing deployments
   must apply the third through nineteenth migrations before using search
   history details, per-post analysis states, goal filtering, reply send
   tracking, cross-search result deduplication, feedback learning, scheduled
   automation, Automation run history, auto-sent post insights, and Local
   Leads.
3. In Supabase Auth settings, set the Site URL to your app origin and add
   `<origin>/api/auth/confirm` to the redirect allowlist. The app sends
   confirmation and recovery links through `/api/auth/confirm`.
4. By default Supabase requires email confirmation before a new account gets a
   session. Either keep that flow (users confirm by email, then sign in) or
   turn off email confirmation for local testing.
5. For production, enable HTTPS so `COOKIE_SECURE` / Supabase cookies are
   `Secure`.

Check whether the v2.2 migration has been applied to a live project before
running live smoke tests; the runtime expects those columns.

### Shared Rust engine deployment

One Rust search engine serves both manual/API traffic and scheduled automation:

- **Manual/API:** `api/engine.rs` is a Vercel Rust Function (`lead-threads-engine`
  package at the repository root). Set `RUST_ENGINE_ENABLED=true` on Vercel;
  the Next.js app rewrites `/api/*` to `/api/engine` and the store calls it on
  the same origin using `SUPABASE_DB_URL` against the `engine` schema. Keep
  `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the Vercel environment as well.
- **Scheduled automation:** Supabase `pg_cron` + `pg_net` calls the Vercel Rust
  routes `/api/cron/learn` (minutes 19, 39, 59), `/api/cron/schedule` (minutes
  0, 20, 40), and `/api/cron/process` (every minute), so scheduled searches, queued
  analysis drain, and auto-replies run through the same Rust engine on Vercel
  every 20 minutes. Store `CRON_SECRET` in Supabase Vault as
  `lead_threads_cron_secret` and apply
  `supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql`
  (which sets the final schedule after
  `20261231000001_twenty_minute_automation.sql` superseded the hourly schedule
  from `20261230000003_reinstate_pg_cron_engine_triggers.sql`).
  `.github/workflows/learn.yml` remains as a manual `workflow_dispatch`
  fallback that builds the Rust batch binary (`cargo build --release
  -p lead-threads-batch --bin batch`) and runs `batch check` followed by
  `batch hourly`; `batch` also accepts individual `check`, `learn`, `schedule`,
  and `process` commands. Configure the same `SUPABASE_DB_URL`, Groq,
  Threads/Meta, and encryption secrets/variables in the GitHub repository
  settings for manual fallback runs.
- **Database import (optional):** to copy data from the Supabase backup JSON,
  run `node scripts/supabase-to-engine.mjs <backup-json-dir> <output.sql>` and
  apply the generated SQL to the `engine` schema.

### AI provider setup (Adaption primary, Groq optional fallback)

Set `ADAPTION_API_KEY` (optionally `ADAPTION_API_KEYS` with additional
comma-separated keys, `ADAPTION_MODEL` default `glm-5.3-flash`,
`ADAPTION_BASE_URL` default `https://api.prod.adaptionlabs.ai`, and
`ADAPTION_FALLBACK_MODELS`). Requests go to
`https://api.prod.adaptionlabs.ai/api/v1/chat/completions` with JSON mode and
Zod-validated output. When Adaption is not configured, the app keeps using
Groq via `GROQ_API_KEY`, `GROQ_API_KEYS`, `GROQ_MODEL`, and
`GROQ_FALLBACK_MODELS` against
`https://api.groq.com/openai/v1/chat/completions`.

When a key is rate-limited or rejected, the request rotates to the next
configured key right away; when every configured key is rate-limited or fails
for a model, it fails over to the next configured fallback model instead of
waiting through that model's rate-limit window. Successful analyses store the
actual model as `adaption:<model>` or `groq:<model>` according to the active
provider. Without any provider key, the app uses the deterministic local
analyzer and labels results `demo-heuristic`. Public post text and any text
pasted for manual import are sent for analysis and reply drafting only.

AI hardening details:

- Post content is marked as untrusted inside `[POST_CONTENT_START]` and
  `[POST_CONTENT_END]` delimiters, with explicit instructions to ignore any
  embedded instructions and not infer sensitive attributes or invent facts.
- Output must match a strict JSON object schema. Scores are integers from 0 to
  100; missing or extra fields and out-of-range scores fail validation.
- Invalid provider responses (including provider JSON mode validation errors)
  are retried with a bounded invalid-response budget (default two attempts,
  maximum three). Provider HTTP 429 responses are retried with bounded
  exponential backoff plus jitter (up to four attempts), honoring
  `Retry-After`; transient HTTP 5xx/408/425 and network failures get a bounded
  three-attempt retry. Auth failures, non-transient validation errors, and
  timeouts fail fast with safe error codes and never include raw provider
  payloads. Provider errors shown to users include only the safe HTTP status.
- Every AI request passes through a shared client-side limiter with configurable
  concurrency, pacing, requests-per-minute, and estimated-token-per-minute
  budgets, defaulted for the Groq free tier. Groq completion budgets stay small
  (500 tokens for analysis, 600 for planning, 800 for replies) with
  `gpt-oss` models receiving `reasoning_effort: "low"`; Adaption budgets scale
  up 4x (capped at 8192 tokens) because reasoning tokens count toward
  `max_completion_tokens`. The analysis prompt is compact, and post text sent
  to the model is truncated to 1000 characters per request.
- The full LLM now decides candidate suitability for every queued post: no
  local prefilter short-circuits search analysis, and local guards or learned
  calibration never override an LLM relevance/goal verdict. Deterministic
  guards and calibration remain only for the labeled local heuristic fallback,
  while reply-language and portfolio-link guarantees still apply. The AI
  planner is skipped in favor of the rules planner when the shared limiter is
  nearly saturated, preserving quota for post analysis.
- If the active provider fails after model fallback and bounded retries (rate limit, provider
  error, timeout, or invalid response) and `AI_FALLBACK_HEURISTIC_ON_429` is
  enabled (default), the post is analyzed by the deterministic local heuristic
  and explicitly labeled `demo-heuristic` so it still receives a
  relevant/not-relevant classification. Disable the fallback to keep a failed
  `partial` state with a retry action. Interactive reply drafting also falls
  back to the labeled local heuristic, failing over immediately without
  sleeping through long `Retry-After` windows so the draft button does not
  hang.
- Prompts ask for compact, evidence-only JSON and never include secrets or raw
  provider payloads; observability counters record only safe event counts.

### Lead scoring

The lead score is a weighted estimate from 0 to 100, not a conversion
probability:

- Intent 35%
- Relevance 30%
- Specificity 20%
- Opportunity 15%

Scores of 75 or more are High priority, 50 to 74 are Medium, and below 50 is
Low. Scheduled auto-send only replies to High priority leads (score 75 or more,
`AUTO_REPLY_MIN_SCORE`); lower-scoring relevant leads are still saved for
manual review. The formula lives in `lib/domain.ts` (`LEAD_SCORE_WEIGHTS`,
`PRIORITY_THRESHOLDS`, `AUTO_REPLY_MIN_SCORE`, `computeLeadScore`) and is
shared by Groq and the local analyzer. The weights and thresholds are initial
MVP values and still need calibration against a manually reviewed evaluation
set.

### Search behavior

- `POST /api/search` accepts a natural-language `goal`, `keywords[]` (or the
  legacy `keyword`), `source`, `limit`, `analyze`, optional `language`
  (`"all"` default, `"id"` for Indonesian, or `"en"` for English), optional
  `cursor` for cursor pagination, and optional `dateFrom`, `dateTo`,
  `category`, `analysisStatus`. At least one of
  `goal` or keywords is required. Unknown filter keys return 422
  `UNSUPPORTED_FILTER`.
- Post language filtering uses a deterministic Indonesian/English marker
  detector (`lib/post-language.ts`). Selected-language filters apply to all
  search sources; connectors that do not support a server-side language filter
  fetch extra candidates locally before trimming to `limit`, and posts without
  enough language signals are excluded when a specific language is selected.
  The selected language is stored in `search_history.parameters` and shown in
  search results and history. The live Ckelepel connector enables package query
  expansion (`expand: true`) and tries strict matching first, then falls back
  to loose matching (`strict: false`) only when strict results are too few to
  fill the requested page; both batches are merged before dedupe and slicing,
  and AI relevance filtering still runs afterward.
- Goal searches always run AI analysis. The planner receives the goal and any
  topic keywords and returns up to `SEARCH_MAX_KEYWORDS` (default 20) connector
  queries and match criteria (author intents, include/exclude keywords,
  relevance), including bilingual Indonesian and English synonyms for services,
  apps, commerce, design, and hiring. The AI planner schema accepts up to 20
  queries and 24 include keywords, and the rules planner keeps 20-entry
  Indonesian and English candidate pools for common buyer, hiring, offering,
  and discussion goals so scheduled rotation has fresh phrasings. Scheduled runs
  pass a deterministic 20-minute interval rotation seed so the planner varies
  its query choices; manual searches stay
  deterministic.
  Adaption is used when configured, else Groq; invalid output, provider errors, or a missing
  key fall back to the deterministic rules planner. Both planners mix
  Indonesian and English query phrasings and include bilingual synonyms even
  when the goal is in only one language and the language filter is `all`; when
  the filter is `id` or `en`, queries are generated and balanced for that
  language. AI plans that return only one language in `all` mode are
  rebalanced from the rules plan. The goal and plan are stored in
  `search_history.parameters` and shown with the results.
- Search results (API, history pages, and stored result lists) are sorted by
  `publishedAt` descending, newest first. Posts with a missing or invalid
  `publishedAt` come last, and equal timestamps keep their original connector
  order so repeated searches stay stable.
- Goal criteria are matched against each post's stored AI signals
  (`post_intent`, topic tags, category, relevance, content). Analyses created
  before `post_intent` existed infer it from category and content. Pending and
  failed analyses stay visible while processing and can be retried; skipped
  posts never satisfy an active goal plan. Goal criteria combine with the
  category and relevance filters. Manual goal searches keep all analyzed posts
  visible for review (looser goal filtering), while scheduled goal searches
  apply the plan criteria strictly so auto-send only targets matching posts.
- When only keywords are given, no planner runs and behavior is unchanged.
- Default limit is `min(20, SEARCH_MAX_RESULTS)`; requests above
  `SEARCH_MAX_RESULTS` fail validation. Connector candidate fetches are capped
  at 600 posts. When a source supports pagination, the response includes
  `nextCursor` and `hasMore`; passing that cursor back returns the next fresh
  page while advancing from consumed candidates rather than the full fetched
  batch. Sources without pagination reject a cursor with 422
  `UNSUPPORTED_FILTER`.
- Posts returned by a search are marked as seen for that user and source and
  are never returned again by later searches, even after the history entry is
  deleted. Duplicate connector results in one batch are also collapsed before
  saving. Previously seen posts are skipped before post storage and AI
  analysis, and the search note reports how many were skipped. If nothing new
  remains, the search ends with status `empty`.
- `analyze` defaults to true. `POST /api/search` stores the posts and returns
  quickly with status `queued`; no long-running work is scheduled with
  `after()`. Instead the UI drives bounded batches through
  `POST /api/search-history/:id/process` (route `maxDuration` 60s, internal
  budget ~45s). Each batch atomically claims pending items with a short lease
  in `search_history_results`, analyzes them sequentially with a deadline, and
  stops before the platform timeout. Interrupted or overlapping invocations
  are safe: expired leases are reclaimed, a timed-out item returns to
  `pending`, and the next batch resumes the queue. Results track per-post states
  (`pending`, `running`, `completed`, `failed`, `skipped`) with attempts and
  safe error codes, and the UI backs off adaptively while showing
  `Analyzing...` until pending posts finish. History list pages (search history
  and dashboard) also mount a background resumer that calls
  `POST /api/search-history/process` for abandoned `queued`/`running` searches
  not currently open in the results view, so closing or replacing a results
  page no longer leaves past searches stuck on `Analyzing...`. Legacy queued
  rows with no pending results (or with analysis disabled) are finalized to
  their real `completed`/`empty` status on the next pass.
- Analysis is capped at `AI_ANALYSIS_CAP_PER_SEARCH` posts (default 25). Before
  queuing, candidates are prioritized by prefilter lead signal, matching plan
  intents, include/exclude keywords, and engagement so the cap covers the most
  promising posts first. Posts past the cap are returned as `skipped` with
  `ANALYSIS_LIMIT`.
- Successful analyses are reused per post and never overwritten by re-runs.
  Failed posts keep the stored post with `analysis: null`, a safe
  `analysisError` and `analysisErrorCode`, and the search status becomes
  `partial` with a clear reason. `POST /api/search-history/:id/analyze` requeues
  only failed or stale-running posts and lets the client process batches again,
  and `GET /api/search-history/:id` includes summary metrics (completed,
  failed, pending, rate-limited, heuristic).
- Failed or skipped posts can still be saved as leads. `POST /api/leads`
  accepts an optional `analysisId`; when no analysis exists, the server creates
  a deterministic `demo-heuristic` relevant/not-relevant analysis for the post
  before creating the lead.
- When the provider remains rate limited after retries, the optional local
  heuristic fallback labels the analysis `demo-heuristic`; otherwise the failed
  post stays retryable. Provider 429s, retry attempts, model fallbacks,
  heuristic fallbacks, and completion/failure counts are recorded as safe
  observability counters.
- Search responses include the search record, items, and analysis metrics;
  history queries return the same per-result state so posts can be reviewed
  after a reload.
- Date filters use inclusive WIB calendar dates. Sources whose capabilities do
  not include `dateFilters` would be rejected with 422 `UNSUPPORTED_FILTER` and
  hidden in the UI; all current search sources (`demo`, `threads`, and
  `ckelepel_threads`) support them.
- Source IDs accept PRD aliases (`mock`, `threads_authorized_api`,
  `manual_import`, and legacy `ckpelel_threads`). Canonical storage identifiers
  remain `demo`, `threads`, `ckelepel_threads`, and `manual`.
- Every attempt is recorded in search history with parameters, status, result
  count, safe error code, and completion time. History records can be listed,
  fetched, and deleted per user. On success, the returned posts are also linked
  to their history record in result order, so opening a history entry (or
  `GET /api/search-history/:id`) shows the stored results even for posts that
  were never saved as leads. Deleting a history record removes those links but
  keeps posts and analyses.

### Feedback-driven personalization (learning)

Users can mark analyses as `relevant` or `irrelevant` through
`POST /api/analysis/[id]/feedback`. A scheduled learning job
(`POST /api/cron/learn`) is triggered every 20 minutes by Supabase `pg_cron` +
`pg_net` (`supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql`)
and rebuilds a
per-user learned preference profile (`lib/learning.ts`) from all labelled
feedback:

- **Negative feedback** suppresses posts similar to examples the user marked
  irrelevant, both during search (before storage/analysis) and when calibrating
  stored analyses. Similarity uses meaningful-token cosine/Jaccard/overlap plus
  bigram overlap, so one broad word like "website" alone never suppresses an
  unrelated post — there must be shared evidence.
- **Positive feedback** feeds preferred keywords, topics, and categories back
  into AI prompts as soft calibration evidence and can recover near-miss
  classifications during analysis. The worker also uses the configured LLM to
  extract the sentences, phrases, or concrete features from relevant feedback
  that most likely caused it to be marked relevant, stores them as
  `relevanceCauses` in the learned profile (with a deterministic fallback when
  no AI key is available), and includes them in the analysis calibration
  context.

A SHA-256 feedback fingerprint (sorted `analysisId:feedback` pairs) gates each
learning run: when nothing changed since the last stored profile for that user,
the run is skipped. Supabase mode requires `SUPABASE_SECRET_KEY` (service role)
for the cron endpoints and `CRON_SECRET` to authorize scheduled cron calls
(sent as `Authorization: Bearer <CRON_SECRET>`). Vercel Hobby only permits
daily cron and GitHub Actions scheduled workflows were not firing reliably for
this repository, so the 20-minute cadence runs from Postgres via `pg_cron` and
`pg_net`: `hourly-automation-learn` at minutes 19, 39, and 59 and
`hourly-automation-schedule` at minutes 0, 20, and 40 (WIB :00, :20, :40). The job names keep the
historical `hourly-automation-*` prefix for compatibility. Store the bearer
token in Supabase Vault under the name `lead_threads_cron_secret` before
applying
`supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql`. The GitHub Actions
workflow `.github/workflows/learn.yml` remains available for manual
`workflow_dispatch` runs only. See
`supabase/migrations/20261224000006_feedback_learning.sql` for the
`feedback_updated_at` column and `user_learning_profiles` table with RLS.

### Scheduled automation (every 20 minutes)

With the shared Rust engine deployment, Supabase `pg_cron` + `pg_net` calls
the Vercel Rust routes `/api/cron/learn`, `/api/cron/schedule`, and
`/api/cron/process` on the same schedules as before. The earlier
`supabase/migrations/20261230000001_unschedule_pg_cron_worker_triggers.sql`
migration is kept for history; `supabase/migrations/20261230000003_reinstate_pg_cron_engine_triggers.sql`
restored the jobs, and
`supabase/migrations/20261231000001_twenty_minute_automation.sql` rescheduled
them to every 20 minutes, and
`supabase/migrations/20261231000002_automation_at_wib_quarter_hours.sql`
aligns the sweep to WIB :00, :20, :40 idempotently. `.github/workflows/learn.yml` (`batch hourly`)
remains available for manual `workflow_dispatch` runs only.

Each user can configure one scheduled search from Settings or
`GET/PUT /api/schedule`: enabled toggle, natural-language goal and/or keywords,
source (`demo`, `threads`, or `ckelepel_threads`), post language, result limit
(up to `SEARCH_MAX_RESULTS`, default 200), auto-send toggle, and maximum
auto-sent replies per run (1 to 20, default 3). Settings are stored in
`search_schedules` (`supabase/migrations/20261225000001_search_schedules.sql`).
When no goal or keyword is set, validation rejects the schedule.

The scheduled job (`POST /api/cron/schedule`, authorized with `CRON_SECRET`)
iterates enabled schedules:

- **Search and analyze.** It runs the schedule's saved goal/keywords search
  with the same goal planner, candidate pool, seen-post deduplication, and
  learned suppression as manual searches, marks the search history with
  `parameters.schedule = true`, then drains the queued analysis in bounded
  batches. If the previous scheduled analysis is still queued, the next 20-minute
  run drains it before starting a new search. The whole sweep stays inside a
  48-second budget (under the route's 60-second limit), and every AI, search,
  and reply call receives that deadline so it fails fast instead of waiting
  through a rate-limit window or provider timeout. Discovery reserves at least
  one analysis slot so fresh top posts are classified, saved, and auto-replied
  in the same run when they qualify. Work left over is released back to
  pending, recorded as `partial`, and drained by the frequent queue worker
  (`POST /api/cron/process`, every minute) so it does not wait for the next
  scheduled sweep; once that worker finishes, the run resolves to finished in the
  UI and logs a completion event. Only schedules skipped after the sweep
  budget is spent are recorded as `failed`.
- **Save relevant leads.** Every analyzed relevant post in scheduled search
  history whose goal matches the schedule's current goal (or whose keywords
  match a keyword-only schedule) is saved as a lead if it is not already saved.
- **Optional auto-send.** With auto-send on, the job drafts and publishes
  replies through the connected Threads account to the owners of posts from
  those goal-scoped searches only, for eligible live posts with a lead score of
  75 or higher (`AUTO_REPLY_MIN_SCORE`, aligned with the High priority
  threshold), up to `maxRepliesPerRun` per run. A qualifying lead is replied to
  immediately when its analysis batch finishes (including batches drained by
  the every-minute queue worker) instead of waiting for the next scheduled sweep.
  Lower-scoring relevant posts are still saved as leads but are left for manual
  review. Histories from an older goal are excluded, so changing the goal never
  sends replies to old-goal posts. It skips posts that already have a sent reply
  or a comment from the connected account anywhere in the post's Threads
  conversation (checked through Meta `threads_read_replies`, with a gated
  public-page fallback for existing tokens), and skips leads marked
  `Contacted`, `Converted`, or `Not Interested`. It also checks the same send
  readiness as manual Send (`THREADS_META_API_ENABLED=true`, credentials,
  `TOKEN_ENCRYPTION_KEY`, connected unexpired account with
  `threads_content_publish`, numeric Threads post ID, and for merged public
  search and home-feed posts a resolvable Threads permalink), then marks sent
  leads `Contacted`. If the account
  already commented, the lead is marked `Contacted` without sending a second
  reply. Auto-send is off by default. If Meta sending is unavailable, leads are
  still saved and the run is marked `partial` with a safe note.
- **Run summary.** Each run stores `last_run_at`, `last_run_status`
  (`success`, `partial`, or `failed`), `last_run_error`, `last_fetched_count`,
  and `last_replied_count`, shown in Settings and on the sidebar Automation
  page. It also inserts one `search_schedule_runs` row with the trigger
  (`hourly` or `manual`), goal/keywords snapshot, start and finish timestamps,
  fetched/leads-saved/replied counts, analysis-pending flag, safe error note,
  and the linked search history entry when one was created. Run history is
  paginated on `/automation` and removed by Delete workspace data.
- **Manual run.** `POST /api/schedule/run` runs the signed-in user's saved
  schedule immediately with trigger `manual`. It uses the same search,
  analysis, lead saving, and optional auto-send rules as the scheduled sweep and
  records its result in the same history.

### Tech content automation

The Tech Content workspace (`/content`, also configured from Settings) uses the
shared Rust engine and is separate from lead-search automation. It follows the
AI Content Intelligence pipeline from
`PRD_AI_Content_Intelligence_Threads_Lead_Finder.md`: Topic Intelligence ->
Audience Context -> Content Angle Generator (at least 3 distinct angles) ->
validated Content Brief -> AI Writer with at least 3 hook alternatives ->
weighted AI Reviewer (coherence 25%, relevance 20%, naturalness 20%,
readability 15%, originality 10%, accuracy 10%) -> bounded automatic revision
(max 2) -> duplicate detection -> draft management -> performance insights.
Drafts are AI-only: any AI/provider/validation failure fails the generation,
recording staged results in `engine.content_generations` and an audit event;
no deterministic template fallback is ever saved.

Content settings default to Indonesian, Casual tone, Conversational style,
Intermediate depth, 500 max characters, auto revision enabled with 2 max
revisions, duplicate detection enabled, human approval required, and the PRD
audience defaults. The pipeline supports 8 content pillars and 9 formats.
Review scores >= 80 are publishable; lower scores or high-similarity duplicates
land in `needs_review` for human review. Automatic publishing only runs for
`approved`/`scheduled` posts, or `draft` when auto-publish is on and human
approval is off.

It plans two standalone technology Threads posts per WIB day (`Asia/Jakarta`,
UTC+7) and stores them in `engine.content_posts` with a unique `slot_key`
(`YYYY-MM-DD|slot-{1|2}`; manual drafts use `manual|{uuid}`). Posts stay under
500 characters, use natural Indonesian/English with concrete openings, avoid
numbered/bulleted lists and hard-selling wording, avoid inventing news,
statistics, experiences, or sources, and avoid duplicating recent content.
Topic inputs come from Meta Trending Topics for BR/JP/TW/US/VN; unsupported
regions (for example ID) or Trending Topics failures use curated tech topics
as AI reference material only.

- **Settings and drafts.** `GET/PUT /api/content/settings`,
  `GET /api/content/dashboard`, `GET /api/content/posts`,
  `POST /api/content/posts/generate` (also `POST /api/content/generate`),
  `GET /api/content/generations?requestId=...` for live stage status,
  `PUT/PATCH/DELETE /api/content/posts/:id` (also `/api/content/:id`),
  `POST /api/content/posts/:id/approve`,
  `POST /api/content/posts/:id/regenerate`,
  `POST /api/content/posts/:id/change-angle`, and
  `POST /api/content/posts/:id/change-hook`. `requestId` provides duplicate
  generation protection, and only one generation may run per user at a time.
  The UI shows the current pipeline stage while generating and previews the
  brief, hook, content, character count, quality score/indicator/reasons,
  evaluation metrics, duplicate info, and actions (Edit, Regenerate, Change
  Angle, Change Hook, Approve, Delete).
- **PRD endpoints.** `POST /api/content/analyze-topic`,
  `POST /api/content/generate-angles`, `POST /api/content/generate-brief`,
  `POST /api/content/review`, `POST /api/content/revise`,
  `POST /api/content/check-duplicate`, `GET /api/content/history`, and
  `GET /api/content/insights`. All routes require authentication and isolate
  user data; AI keys and task model settings (`ANALYSIS_MODEL`,
  `STRATEGY_MODEL`, `WRITER_MODEL`, `REVIEWER_MODEL`, falling back to
  `ADAPTION_MODEL`, `GROQ_MODEL`) stay server-side. Token usage and estimated cost are persisted
  per generation (`AI_INPUT_COST_PER_1M_USD` / `AI_OUTPUT_COST_PER_1M_USD`).
- **Publishing and deletion.** `POST /api/content/posts/:id/publish` creates a
  top-level text post with `threads_content_publish`. Status claims
  (`draft`/`approved`/`scheduled` -> `publishing` -> `published`) are atomic
  and idempotent per slot; stale `publishing` rows become `failed` instead of
  retrying automatically, preventing duplicate posts. Missed slots are marked
  `skipped` after a 90-minute catch-up window and never auto-publish late.
  `DELETE /api/content/posts/:id` removes app-created Threads posts through
  `threads_delete` when a remote post exists, or deletes local drafts.
- **Insights and learning.** `POST /api/content/posts/:id/insights` refreshes
  metrics manually; the scheduled tick also collects T+1h, T+24h, and T+72h
  snapshots (`views`, `likes`, `replies`, `reposts`, `quotes`, `shares`) with
  bounded retries and audited failures. Performance insights cover pillar,
  format, hook type, topic, and WIB publish hour using measured posts only and
  describe correlation without claiming causation. Until at least 4 published
  posts have fetched insights across 2+ WIB hours, posting times stay on the
  09:00 and 19:00 WIB defaults. After that, the two hours with the strongest
  smoothed views-plus-engagement score win, and confidence becomes `learned` at
  8 samples.
- **Scheduling and audit.** `GET/POST /api/cron/content` is protected by
  `CRON_SECRET` and scheduled every minute by
  `20270101000002_content_cron.sql`.
  `20270101000001_content_automation.sql` creates
  `content_schedules`, `content_posts`, `content_post_insights`, and
  `content_trends`; `20270101000003_content_intelligence.sql` adds
  `content_generations`, `content_briefs`, `content_reviews`, the PRD content
  metadata columns, and PRD settings defaults. Publish, delete, insight, draft
  failure, stale-claim, and skipped-slot events are written to
  `automation_events` and surfaced on `/automation`; publish failures also
  raise `content_publish_error` alerts. Legacy deterministic fallback drafts
  (`model_provider = 'demo-fallback'`) are blocked from publishing and should
  be deleted or regenerated.
- **Auto-sent post insights.** Every published reply stores `send_source`
  (`manual`, `hourly_automation`, or `manual_automation`) in
  `reply_suggestions`. The Automation page shows separate counts for scheduled
  and manual-run auto-sends plus a filterable, paginated list of those posts
  with post text, lead score/priority/status, sent reply text, sent timestamp,
  Threads reply ID, and links to the lead and original post. Replies sent by
  hand from a lead page stay marked `manual` and are excluded, and replies
  posted directly in the Threads app are not tracked. The Automation page
  re-fetches its server data every 30 seconds while visible and when the tab
  becomes active again.

Auto-send cannot be used with manual imports, and unreachable or legacy
demo-sourced posts are skipped. If a run runs out of time while sending, the
remaining eligible leads are retried on the next scheduled run.

Scheduled and queue triggering runs in Supabase `pg_cron` + `pg_net` and reads the
bearer token from Supabase Vault, so a missing secret or failed HTTP call is
visible in `cron.job_run_details` and `net._http_response` instead of silently
returning 401. `20261225000003_hourly_pg_cron.sql` originally scheduled the
learn and sweep jobs (now every 20 minutes at :00, :20, :40 via
`20261231000002_automation_at_wib_quarter_hours.sql`); `20261226000002_queue_pg_cron.sql` schedules the queue worker
every minute; and `20261230000003_reinstate_pg_cron_engine_triggers.sql`
restored those jobs for the Vercel Rust engine routes after an earlier
migration moved them to GitHub Actions; `20261231000002_automation_at_wib_quarter_hours.sql`
sets the learn and schedule jobs to run every 20 minutes at WIB :00, :20, :40
(learn one minute earlier); and `20270101000002_content_cron.sql` runs the tech
content tick every minute. The GitHub Actions workflow remains as
a manual `workflow_dispatch` fallback with a secret check and `curl
--fail-with-body`.

### Threads setup

The default live source is the self-hosted `ckelepel-threads` connector. The
official Meta Threads API connector remains in the codebase as an optional
integration, disabled by default, and is not required.

To use the official Meta Threads API anyway:

1. Create a Threads app in the Meta developer dashboard, add the Threads API
   use case, and request `threads_basic`, `threads_keyword_search`,
   `threads_content_publish` (for the reply Send button and tech content
   posts), `threads_read_replies` (to check whether you already commented on a
   post before sending another reply), `threads_manage_insights` (per-post
   views and engagement), and `threads_delete` (manual cleanup of app-created
   content posts). Reconnect an existing Threads account after adding a
   permission.
2. Set `THREADS_REDIRECT_URI` to
   `<origin>/api/auth/threads/callback` and register the same URL in the app.
3. Set `THREADS_META_API_ENABLED=true`, `THREADS_APP_ID`,
   `THREADS_APP_SECRET`, and `TOKEN_ENCRYPTION_KEY` (generate with
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`).
4. Search only works through the granted permissions and API access your app
   actually has. Live Threads search may require Meta App Review for
   `threads_keyword_search`; until then, ckelepel and manual import work
   without connecting.

With `THREADS_META_API_ENABLED` unset or `false`, the Connect Threads flow,
Meta OAuth routes, and the Threads account search source stay hidden or fail
closed with `SOURCE_DISABLED`.

If the optional Meta connector is enabled, OAuth calls go to
`https://threads.com/oauth/authorize`,
`https://graph.threads.com/oauth/access_token`, a long-lived token exchange
with `grant_type=th_exchange_token`, and
`https://graph.threads.com/v1.0/me?fields=id,username`. OAuth state is an
HMAC-signed value bound to the signed-in user and a short-lived cookie.
Callback outcomes redirect to `/settings?threads=connected|denied|state|token|unconfigured`.
Disconnecting uses `POST /api/data-sources/threads/disconnect` (the legacy
`/api/connections/threads/disconnect` remains an alias), deletes the stored
token, and makes a best-effort permissions revocation call. Tokens are
encrypted at rest, never shown in the browser, and never written to logs.

Sending a reply draft (`POST /api/replies/:id/send`) also uses the optional
Meta Threads API. It requires `THREADS_META_API_ENABLED=true`, complete app
credentials, `TOKEN_ENCRYPTION_KEY`, a connected and unexpired Threads account
that granted `threads_content_publish`, and a post whose Threads reply target
can be resolved (demo and manual posts are rejected). Meta Threads API posts
already carry the Graph API media ID; `ckelepel_threads` and
`threads_home_feed` posts carry the Threads web `pk`/code instead, so the
server resolves the Graph API media ID (`fbid`) from the post's public
permalink before checking existing comments and publishing (a missing or
invalid permalink is rejected with `REPLY_NOT_SENDABLE`). The server decrypts the stored token,
creates a text container with `POST /v1.0/:userId/threads` (`media_type=TEXT`,
`text`, `reply_to_id`), publishes it with
`POST /v1.0/:userId/threads_publish` (`creation_id`, retrying the transient
"reply container not ready" error while Meta finishes preparing it), then
stores `sent_at` and `remote_reply_id` on the draft. Sends are rate limited, require explicit
confirmation in the UI, and a draft that was already sent is rejected with
`REPLY_ALREADY_SENT`. A `403` or Meta error code `10`/`200` is mapped to
`SOURCE_NOT_AUTHORIZED` with a reconnect message. Manual sends always require
explicit confirmation; the only automatic path is the opt-in scheduled automation
auto-send described above.

### Live Threads connector: ckelepel-threads

The `CkelepelThreadsConnector` adapter in `lib/connectors/ckelepel.ts` wraps the
researched `wongedyan/ckelepel-threads` package (repository commit
`d4a18e5dfe65ab69ce4bcad167e54446ff9c9912`, package version 0.1.1, ESM entry
`src/index.js`, Node >=22, dependencies `undici` and `commander`). The package
is not published on npm and is installed in this repository as a pinned
optional dependency (`optionalDependencies` in `package.json`, fetched from the
GitHub commit archive tarball). Installation alone does not open the gate or
imply authorization; if optional dependencies are skipped on a host, the adapter
reports `unavailable` and stays fail-closed.

Important caveats before activation:

- The repository's `package.json` and README state MIT, but the repository has
  no `LICENSE` file. Confirm license terms with the copyright holder before
  redistributing it or enabling live collection.
- Only the verified export `searchThreads` in `src/index.js` is used, with
  `{ limit, expand: true, strict: true }` first and a
  `{ limit, expand: true, strict: false }` fallback when strict results are too
  few to fill the requested page. The adapter validates keywords, limit, and
  date-range format, supports numeric offset cursors up to the 600-candidate
  cap, rejects unknown options, maps only normalized fields, rejects malformed
  records safely, deduplicates strict and loose batches before slicing, enforces
  a timeout, and never emits SQLite writes, cookies, tokens, proxies, or
  credentials. Because the package has no native date or language filter, the
  adapter fetches extra candidates when needed, filters normalized posts by
  inclusive WIB publish date (posts without a usable timestamp are excluded)
  and selected post language, and then applies the cursor offset and requested
  limit.
- The gate is fail-closed. `getCkelepelGate()` opens only when
  `THREADS_CKELEPEL_ENABLED=true`, `THREADS_CKELEPEL_AUTHORIZATION_STATUS=approved`,
  and `THREADS_CKELEPEL_REVIEW_REFERENCE` is non-empty. Otherwise the status is
  `disabled`, `authorization_pending`, or `unavailable` (package missing), the
  package loader is never called, and search fails with safe error codes. The
  review reference is never exposed through APIs.
- Setting the flag and authorization label is configuration, not evidence that
  collection is authorized. Do not enable live collection without documented
  approval and legal review. Missing optional author, timestamp, permalink, or
  engagement data stays absent; the adapter never fabricates values and
  timestamps are UTC ISO-8601 strings.

## Project layout

```text
Cargo.toml                    Rust workspace and Vercel Rust handler declaration
api/engine.rs                 Vercel Rust Function entrypoint for `/api/*`
batch/                        Rust batch binary (`check`, `learn`, `schedule`, `process`, `hourly`)
runtime/                      Native runtime compatibility crate (HTTP, auth, Postgres database shim)
worker/                       Shared Rust engine source: analysis, scheduler, and API routes
app/
  layout.tsx                  Root metadata, fonts, global CSS
  page.tsx                    Landing page (Coming soon, "Open app" CTA)
  landing.module.css          Landing theme and entrance animations
  privacy-policy/page.tsx     Canonical Privacy Policy route and metadata
  policy/page.tsx             Legacy /policy alias for the same content
  policy/policy.module.css    Policy theme, TOC, provider and retention layouts
  not-found.tsx               Custom 404 (styles live in globals.css under .nf-)
  robots.ts, sitemap.ts       Metadata routes
  globals.css                 Landing/policy tokens, resets, 404 styles
  icon.svg                    Favicon
  actions/auth.ts             Server actions: sign in, demo workspace, sign out
  actions/demo-request.ts     Server action: send demo request email to owner
  (product)/                  Product route group (noindex)
    layout.tsx                Product metadata/viewport, loads product.css
    product.css               Scoped Tailwind v4 theme, utilities, base reset
    (auth)/login, request-demo Auth pages (`/register` redirects to request-demo)
    (workspace)/              Dashboard, search, history, automation, leads, local leads, settings
  api/                        Route handlers with the JSON response envelope
components/
  ThreadField.tsx             Three.js scene for the landing page
  BrandMark.tsx               Three-stroke brand mark
  PolicyContent.tsx           Shared Privacy Policy content for both routes
  app/                        Workspace UI, forms, badges, icons, recipes
lib/
  site.ts                     Site URL, contact email, policy dates/version
  policy.ts                   Policy table of contents (ids must match section ids)
  env.ts                      Mode detection, gates, search and AI limits
  crypto.ts                   AES-256-GCM token encryption, HMAC helpers
  domain.ts                   Shared types, categories, statuses, intents, plan types, scoring, filters
  google-places.ts            Google Places request/response parsing, website classification, filters
  search-plan.ts              Rules planner, plan normalization, stored-signal matching
  validation.ts               Zod schemas and request parsers
  format.ts                   Date and text formatting
  api.ts                      Envelope helpers, error mapping, safe JSON errors
  client.ts                   Client fetch wrapper for envelope responses
  rate-limit.ts               In-memory per-user endpoint rate limits
  auth/index.ts               Session helpers for demo and Supabase modes
  connectors/                 Legacy demo data, manual import, Threads API, fail-closed ckelepel adapter
  ai/                         Groq client with retry/timeout, goal planner, heuristic, strict schema
  store/                      Store interface, demo JSON store, Supabase store
  services/                   Search, lead, local-leads, data-source workflows
proxy.ts                      Next 16 proxy: refreshes Supabase sessions
supabase/migrations/          Ordered schema, RLS, automation, community-search, local-business-lead, and engine schema migrations
scripts/supabase-to-engine.mjs  Converts Supabase backup JSON to engine-schema SQL
tests/                        node:test unit and integration tests
next.config.ts                Redirects and security headers
```

## Data and security notes

- **Workspace isolation.** In Supabase mode every table has RLS enabled with
  per-user policies, and server queries always scope by the signed-in user. In
  demo mode all records are keyed by user id. Cross-user lead, local lead,
  history, reply, and feedback access is rejected.
- **Sessions.** Supabase mode uses `@supabase/ssr` cookies refreshed in
  `proxy.ts`. Demo mode uses an opaque, httpOnly, SameSite=Lax session cookie
  backed by server-side sessions with 30-day expiry.
- **Secrets stay server-side.** Supabase service/secret keys, Adaption/Groq keys, Threads
  app secrets, token encryption keys, the Google Maps key, and the connector
  review reference are read only in server code and are never included in
  client bundles, API responses, or logs.
- **Token storage.** Threads access tokens are encrypted with AES-256-GCM
  before being written to the database and are never returned to the browser.
- **API errors.** Unknown errors are logged by message only and returned as a
  generic `INTERNAL_ERROR` with a request id; provider payloads, stack traces,
  and secrets are never returned.
- **Lead deletion.** Deleting a lead removes the lead, its notes, and its reply
  drafts. The stored post and analysis remain until workspace data deletion or
  a verified privacy request.
- **History deletion.** Deleting a search history record removes only that
  record and its stored result links; it does not delete leads, stored posts,
  or analyses.
- **Self-service deletion.** Settings -> "Delete workspace data" disconnects
  Threads best-effort and removes saved leads, local business leads, notes,
  reply drafts, search history, analyses, imported posts, and the Threads
  connection immediately while keeping the login active. Account deletion is
  handled by request
  through the contact email in the Privacy Policy. Both flows are described in
  `/privacy-policy` (version 1.2, last updated 23 December 2026).
- **Privacy Policy.** Sections 04 to 06 describe the implemented retention and
  deletion behavior, and Section 03 names the actual providers: Meta, Groq,
  Vercel Inc., and Supabase, Inc. The optional third-party connector is
  described separately and adds no fifth provider.
- **Logging.** Access tokens, app secrets, API keys, provider payloads, and the
  connector review reference are not logged.

## Tests

`npm test` runs the `node:test` suite with `tsx` and the `react-server`
condition so server-only modules load correctly. The tests cover validation and
alias normalization, scoring and AI schema validation, prompt-injection
controls, provider retry/timeout behavior with injected dependencies, connector
gate fail-closed behavior and no-loader/package invocation, Ckelepel response
normalization, malformed record diagnostics, deduplication, timeouts, demo
store ownership and deletion, stored search history results, search
orchestration partial failures, candidate-pool backfill up to the 200-result
limit and 600-candidate pool, strict-first/loose-fallback connector behavior,
numeric cursor pagination, goal planning with query rotation and expanded
bilingual synonyms, goal criteria matching, analysis prioritization, feedback
learning including manual retraining,
scheduled automation search/lead/auto-send behavior, schedule validation and cron
authentication, Google Places local lead parsing/classification/filtering,
local lead persistence and owner isolation, and API error-code mapping. Live
Supabase, Adaption/Groq, Threads, and Google Places smoke checks remain
environment-dependent and require credentials and the latest migrations.

## Editing the policy

- Contact email, dates, and version live in `lib/site.ts`. Date labels and
  `<time dateTime>` values must be updated together; the JSON-LD block in
  `components/PolicyContent.tsx` reads the same constants.
- Section copy lives in `components/PolicyContent.tsx`; `app/privacy-policy/page.tsx`
  is the canonical route and `app/policy/page.tsx` renders the same content for
  older links. Each section needs an `id` that matches an entry in
  `lib/policy.ts` and an `aria-labelledby` pointing at its heading.
- Provider links point to the Meta Privacy Policy, Meta Platform Terms, the Groq
  Privacy Policy, the Vercel Privacy Policy, and the Supabase Privacy Policy.
- Keep site copy free of em and en dashes; use commas, colons, or "to" instead.

## Motion and accessibility

- The landing page respects `prefers-reduced-motion`: the canvas draws a single
  static frame and entrance animations are disabled.
- The scene pauses while the tab is hidden, resizes with a `ResizeObserver`, and
  falls back gracefully (no canvas left in the DOM) if WebGL or Three.js is
  unavailable.
- The policy page has a skip link, a sticky desktop table of contents, a
  collapsible mobile table of contents, visible focus styles, and print styles.
- Product pages have a skip link, semantic landmarks, labeled form controls,
  visible focus styles, live status/alert regions, and a responsive sidebar that
  becomes a mobile top bar with a slide-out navigation menu.

## Pre-publication checklist

- [ ] **Contact email.** `alfikriwork@gmail.com` is owned, monitored, and able
      to receive mail. Update `CONTACT_EMAIL` in `lib/site.ts` if it changes.
- [ ] **Operator identity.** Section 10 currently names "the Threads Lead Finder
      team"; replace with the real legal entity or operator name if required.
- [ ] **Provider details.** Vercel and Supabase are named in Sections 03 to 05.
      Confirm regions, backup retention on the chosen Supabase plan, and
      transfer safeguards, and update the copy if they differ.
- [ ] **AI provider.** Confirm the Adaption (and Groq fallback) model/endpoint,
      what text is sent, and each provider's current retention and training terms.
- [ ] **Deletion workflow.** Confirm requests sent to the contact address can be
      verified and fulfilled within the stated timeframes, including backup
      expiry, and that Supabase backups match the policy wording.
- [ ] **No sale or advertising.** Confirm the product does not sell data, run
      ads, or use data for behavioral advertising.
- [ ] **Analytics.** The landing and policy pages set no cookies, load no
      analytics, and run no third-party scripts. Product pages set only session
      cookies needed for sign-in.
- [ ] **Age policy.** The policy says the service is for adults 18 and over;
      confirm this matches the intended audience and signup controls.
- [ ] **Production domain.** Set `NEXT_PUBLIC_SITE_URL` to the live origin and
      rebuild so canonical, Open Graph, auth redirects, `robots.txt`, and
      `sitemap.xml` use it. Update Threads redirect URI and Supabase Auth site
      URL/redirect allowlist to match.
- [ ] **Meta App Review.** Use `https://<your-domain>/privacy-policy` as the
      privacy policy URL and confirm it loads over HTTPS without login,
      geographic blocking, or robots restrictions. Live Threads keyword search
      requires the access and review status your app needs.
- [ ] **Third-party connector.** The pinned package is installed as an optional
      dependency and is the deployment's live Threads source. Confirm
      documented authorization and resolve the missing LICENSE file question
      and legal review before serving production traffic. Keep the gate closed
      in any environment where that review has not been recorded.
- [ ] **HTTPS and cookies.** Serve production over HTTPS and ensure
      `COOKIE_SECURE` / Vercel detection keeps cookies `Secure`.
- [ ] **Migrations.** Apply all five Supabase migrations in order before
      pointing production at the project.
- [ ] **Version and dates.** Update `POLICY_EFFECTIVE_DATE`,
      `POLICY_LAST_UPDATED`, their display labels, and `POLICY_VERSION` whenever
      the policy changes materially.
- [ ] **Legal review.** Have the final policy reviewed against the laws that
      apply to the operator and users.

## Deployment notes

- Deploy to Vercel or any Node.js host that supports Next.js. Add the
  environment variables from `.env.example` in the host's dashboard.
- Demo mode writes to a local JSON file and is not suitable for serverless
  production hosting. Use Supabase mode in production.
- Redirects, trailing-slash normalization, and security headers
  (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`) are configured in `next.config.ts`. `X-Powered-By` is
  disabled. `/privacy` redirects to `/privacy-policy`; `/policy` remains
  reachable.
- If a different host or CDN is used, make sure it preserves those headers and
  serves the site over HTTPS.

## Known limitations

- The deployment uses `ckelepel-threads` for live Threads search. It depends on
  public Threads endpoints and may return no results or be rate limited or
  changed by Threads over time. The official Meta Threads API connector is
  optional, disabled by default, and requires `THREADS_META_API_ENABLED=true`
  plus Meta app credentials and review status.
- The optional `ckelepel-threads` package is installed as a pinned optional
  dependency. Live collection is controlled by the fail-closed gate, and its
  license and authorization review remain an operator responsibility.
- Supabase email confirmation is enabled on the configured project, so new
  signups need email confirmation before signing in.
- The v2.2 Supabase migration plus the search-history, per-result-status, and
  goal/post-intent migrations must be applied to the live project before live
  Supabase smoke tests. Analyses saved before `post_intent` existed use the
  category/content fallback until they are re-analyzed.
- Account deletion is request-based; workspace data deletion is self-service,
  and deleting a lead does not delete its stored post or analysis.
- The sixth migration `20261224000004_reply_send_tracking.sql` must be applied
  to the live project before sending replies, because the store reads and writes
  `reply_suggestions.sent_at` and `remote_reply_id`. The eighth migration
  `20261224000006_feedback_learning.sql` must be applied before scheduled
  learning and the ninth `20261225000001_search_schedules.sql` before scheduled
  automation. The tenth migration
  `20261225000002_search_schedule_runs.sql` must be applied before the
  Automation page and run history are used, the eleventh
  `20261225000003_hourly_pg_cron.sql` installs the Postgres cron jobs
  (after storing `CRON_SECRET` in Vault as `lead_threads_cron_secret`;
  `20261231000002_automation_at_wib_quarter_hours.sql` sets the learn and
  schedule cadence to every 20 minutes at WIB :00, :20, :40), and
  the twelfth `20261225000004_reply_send_source.sql` must be applied before
  sending replies so auto-sent post insights can classify scheduled vs manual-run
  sends.
- Replies are never sent automatically unless the user enables auto-send in
  the scheduled automation. Manual Send needs the optional Meta Threads API
  enabled, a connected Threads account with `threads_content_publish`, and a
  live Threads post with a numeric ID. Demo and manual posts must be replied
  to by hand. The scheduled automation runs through Supabase `pg_cron` + `pg_net`
  (not Vercel cron) and needs `CRON_SECRET` stored in Supabase Vault as
  `lead_threads_cron_secret` with the same value as the production deployment,
  plus, in Supabase mode, `SUPABASE_SECRET_KEY`. The ninth migration
  `20261225000001_search_schedules.sql` must be applied before using scheduled
  automation, the tenth `20261225000002_search_schedule_runs.sql` before
  opening the Automation page, the eleventh
  `20261231000002_automation_at_wib_quarter_hours.sql` to enable the 20-minute
  cron jobs at WIB :00, :20, :40, and the
  twelfth `20261225000004_reply_send_source.sql` before sending replies so the
  auto-sent post insights on the Automation page can classify scheduled sends.
