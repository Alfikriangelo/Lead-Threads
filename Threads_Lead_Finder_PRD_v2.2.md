# THREADS LEAD FINDER
## Product Requirements Document (PRD)

**Document Version:** 2.2  
**Date:** 23 December 2026  
**Status:** Draft - Implementation Specification  
**Product Type:** SaaS Web Application  
**Product Category:** Lead Discovery & Lead Management  
**Initial Market:** Website Development Services  
**Previous Documents:** PRD v2.0, PRD v2.1 Self-Hosted Threads Data Connector, Privacy Policy Page PRD v1.0

---

## Document Control

### Purpose

This document extends the existing Threads Lead Finder PRD. It does not replace the product direction, requirements, or privacy requirements defined in PRD v2.0 and Privacy Policy PRD v1.0. It consolidates the product requirements and adds implementation-level specifications needed to build, test, run, and deploy the application.

### Document hierarchy

1. PRD v2.0 remains the source of the original product vision, user needs, core feature scope, and lead workflow.
2. PRD v2.1 defines the proposed self-hosted `ckelepel-threads` connector and its integration boundary.
3. Privacy Policy Page PRD v1.0 remains the source of the public privacy-policy page requirements.
4. This PRD v2.2 consolidates those requirements and adds technical implementation, testing, and operational guidance. If a conflict is discovered, it must be documented and resolved rather than silently changing the earlier product intent.

### Important implementation status

This document is a specification, not evidence that the application or any integration has already been implemented. The actual repository, installed package version, package exports, database schema, environment, and deployed infrastructure must be inspected before implementation. Existing project code and migrations must be preserved and extended; do not create a replacement application or duplicate existing functionality.

### Requirement priority

- **Must:** Required for the MVP or for safe operation.
- **Should:** Important, but may follow the first working MVP.
- **Could:** Optional enhancement.
- **Blocked:** Cannot be enabled until an external dependency, permission, or decision is resolved.

---

# 1. Product Overview

## 1.1 Background

Threads contains public conversations in which users may express business needs, ask for recommendations, or seek professional services. Manually finding and evaluating these conversations can be time-consuming.

Threads Lead Finder is a web application intended to help service providers discover potentially relevant business opportunities, qualify them with AI assistance, and manage them in a structured workspace. The initial market is website development services.

The application is a lead discovery and lead management product. It is not a social media publishing, account-growth, or social media management product. Its actual purpose must be represented accurately in product descriptions, privacy disclosures, and any platform review.

## 1.2 Product vision

Build a centralized, AI-assisted lead discovery workspace that helps users find relevant demand signals, understand the expressed need, prioritize opportunities, and manage follow-up activities under the user's control.

## 1.3 Product objectives

1. Reduce manual effort in discovering potential customers.
2. Identify content that expresses a relevant website-development need.
3. Classify and explain potential leads using AI.
4. Prioritize leads using transparent internal scoring criteria.
5. Save, search, filter, and manage potential leads.
6. Help users prepare contextual reply drafts without automatically sending messages.
7. Support multiple data sources through a consistent connector architecture.
8. Preserve user privacy, source restrictions, and applicable data-processing requirements.

## 1.4 Target users

- Freelance web developers.
- Web development agencies.
- Software development service providers.
- Digital service businesses.
- Independent sales and business-development professionals.

## 1.5 Primary user problem

A user needs a practical way to identify relevant demand signals, distinguish genuine requests from general discussion, prioritize the most promising opportunities, and keep track of their own follow-up process.

## 1.6 Product principles

- **Authorized access first:** A technically accessible source is not automatically an authorized source.
- **Human in control:** AI output is advisory. Users decide whether a result is a lead and whether/how to contact anyone.
- **Explainability:** Classification and scoring should include understandable reasons.
- **Data minimization:** Collect, store, and send only information necessary for an approved feature.
- **Source independence:** Core lead-management functionality must not depend on a single data provider.
- **No fabricated certainty:** Scores are prioritization estimates, not verified conversion probabilities.

---

# 2. Scope

## 2.1 MVP scope

The MVP includes:

1. User registration, login, logout, and protected workspace.
2. Data-source configuration and source status.
3. Search form and search history.
4. A connector abstraction with a mock connector for development and tests.
5. A `CkelepelThreadsConnector` adapter that can be developed and tested without activating live collection.
6. Content normalization, validation, and deduplication.
7. AI-assisted lead classification and scoring using the configured AI provider.
8. Lead result review and save workflow.
9. Lead management with status, notes, search, and filters.
10. Dashboard overview and basic analytics.
11. User-controlled reply suggestions.
12. Privacy policy route, account/data controls, logging, and error handling.
13. Local development and deployment configuration.

## 2.2 Explicitly blocked functionality

Live Threads collection through `ckelepel-threads` is **disabled by default**. It may only be enabled after the product owner has documented and verified that the exact collection method, data categories, purpose, commercial lead-discovery use, processing, and retention are permitted by the applicable platform terms and any required written authorization.

Development access to an official API, public visibility of a post, availability of an open-source scraper, or successful local execution does not independently establish permission for commercial prospect discovery.

## 2.3 Out of scope

- Automated mass messaging or unsolicited replies.
- Automatically sending AI-generated messages.
- Automated likes, follows, reposts, or engagement manipulation.
- Accessing private messages or private account data without explicit authorization.
- Circumventing authentication, access controls, CAPTCHA, rate limits, blocks, or platform restrictions.
- Cookie/session harvesting, account rotation, proxy rotation, or other restriction-evasion mechanisms.
- Selling or purchasing lead datasets as part of the MVP.
- Complex CRM integrations.
- Multi-platform publishing or social media management.
- Claiming platform approval or endorsement without evidence.

## 2.4 Development-mode scope

Before live-source authorization, the team can complete the application using:

- Deterministic mock records representing normalized source content.
- Manually imported records only where the user has the right to provide and process them.
- Synthetic test fixtures that do not represent real individuals.
- AI test inputs that are synthetic or otherwise approved for processing.

The UI must clearly label mock/test data so it cannot be mistaken for live Threads results.

---

# 3. Users, Roles, and Core User Journeys

## 3.1 Roles

### Workspace user

Can manage their own profile, searches, leads, notes, and permitted source connections.

### Product operator / administrator

Can configure application-level integrations and operational settings through a secure server-side process. Administrative privileges must not automatically grant access to private user data unless required and explicitly controlled for support or security purposes.

The MVP may use a single-user workspace model, but database ownership and authorization rules must be designed so that one user's records cannot be accessed by another user.

## 3.2 Primary journey: discover leads

1. User signs in.
2. User opens the Search page.
3. User selects an enabled data source.
4. User enters one or more keywords and supported filters.
5. Backend validates the request and source availability.
6. Connector retrieves authorized records or the mock connector returns fixtures.
7. Backend normalizes and validates the records.
8. Duplicate records are identified.
9. Eligible records are sent to the AI analysis service if AI processing is enabled and permitted.
10. Results are displayed with source, content, classification, score, and explanation.
11. User reviews the results and saves relevant leads.

## 3.3 Primary journey: manage a lead

1. User opens Leads.
2. User searches or filters saved leads.
3. User opens a lead detail view.
4. User reviews source content and AI explanation.
5. User updates status and notes.
6. User may request a reply draft.
7. User edits and copies the draft manually if desired.

## 3.4 Primary journey: disconnect a source

1. User opens Settings > Data Sources.
2. User selects Disconnect.
3. Backend revokes or removes the connection where supported.
4. Tokens are invalidated/deleted according to the implemented lifecycle.
5. UI displays the final connection state.
6. Any associated data handling follows the documented retention and deletion policy.

---

# 4. Technology and Runtime Requirements

## 4.1 Proposed stack

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | Existing Next.js application | Web UI and routing |
| Language | TypeScript | Application and connector code |
| Styling | Existing Tailwind CSS setup | UI styling |
| Backend | Next.js Route Handlers/API routes already used by the project | Server-side business logic |
| Database | PostgreSQL through Supabase | Persistent application data |
| Authentication | Supabase Auth | User authentication |
| AI provider | Groq API, subject to provider/privacy verification | Classification, scoring assistance, reply drafts |
| Threads source adapter | `ckelepel-threads`, subject to technical and authorization gates | Optional source integration |
| Hosting | Existing Vercel deployment, if confirmed | Application hosting |
| Version control | GitHub | Source control and CI workflow |

This stack is inherited from the earlier PRD and must be checked against the existing repository. Do not upgrade or replace major dependencies without reviewing compatibility and documenting the reason.

## 4.2 Runtime for `ckelepel-threads`

The repository documentation describes Node.js 22+ and uses Node's built-in SQLite capability. Treat this as a repository claim to verify against the exact commit/package version being installed.

Before integrating:

- Confirm the package's current README and license.
- Inspect `package.json`, `exports`, entry points, dependencies, and TypeScript declarations.
- Confirm the actual exported function names and parameter/return types.
- Confirm compatibility with the application's Node.js runtime and deployment platform.
- Confirm whether the connector can run in the selected server runtime. It must not be imported into browser/client bundles.
- Confirm whether the package uses native modules or Node APIs unavailable in the target deployment environment.
- Pin a reviewed version or commit. Avoid unbounded dependency updates.

The package's advertised performance, data availability, and reliability must not be treated as verified service-level guarantees.

## 4.3 Existing repository inspection gate

Before coding, record:

- Current repository root and branch.
- Node.js and package-manager versions.
- Package manager and lockfile.
- Next.js version and router structure.
- Existing authentication implementation.
- Existing Supabase client/server setup.
- Existing database migrations and schema.
- Existing AI service and prompt/schema implementation.
- Existing UI components and route conventions.
- Current deployment target and runtime configuration.

No new Next.js project should be generated if the LeadThreads project already exists.

---

# 5. System Architecture

## 5.1 Logical layers

### Presentation layer

- Dashboard.
- Search page.
- Search result list/detail.
- Leads list/detail.
- Settings and data-source status.
- Privacy Policy page.

### Application layer

- Authentication and authorization checks.
- Search request validation.
- Search orchestration.
- Connector selection and execution.
- Normalization and deduplication.
- AI classification and scoring orchestration.
- Lead persistence and management.
- Reply-draft generation.

### Integration layer

- `MockLeadConnector` for local development and automated tests.
- `CkelepelThreadsConnector` adapter, disabled until authorized.
- `ThreadsApiConnector` only for the exact official API features and permissions that are granted and allowed.
- `ManualLeadImportConnector` for user-provided data where permitted.
- `GroqAIProvider` for AI features after provider and privacy review.

### Data layer

- Supabase Auth identity.
- PostgreSQL tables.
- Row Level Security policies.
- Database migrations.
- Approved retention and deletion workflows.

## 5.2 High-level flow

```mermaid
flowchart TD
    A[User signs in] --> B[Search page]
    B --> C[Submit search criteria]
    C --> D[Validate user, source and request]
    D --> E{Source enabled and authorized?}
    E -- No --> F[Return blocked/source unavailable state]
    E -- Yes --> G[Select connector]
    G --> H[Retrieve authorized records]
    H --> I[Normalize and validate]
    I --> J[Deduplicate]
    J --> K{AI processing enabled and permitted?}
    K -- No --> L[Show unanalysed results]
    K -- Yes --> M[AI classification and scoring]
    M --> N[Validate structured AI output]
    N --> O[Persist permitted results]
    L --> P[Display search results]
    O --> P
    P --> Q[User reviews and saves lead]
    Q --> R[Lead management and dashboard]
```

## 5.3 Connector abstraction

All connectors must return the same internal normalized record format. Business logic must not depend directly on a particular package's response shape.

Proposed TypeScript contract:

```typescript
export type LeadSource =
  | "mock"
  | "threads_authorized_api"
  | "ckelepel_threads"
  | "manual_import";

export interface SearchCriteria {
  keywords: string[];
  limit: number;
  dateFrom?: string;
  dateTo?: string;
  cursor?: string;
}

export interface NormalizedPost {
  source: LeadSource;
  externalPostId: string;
  authorIdentifier?: string;
  authorUsername?: string;
  content: string;
  permalink?: string;
  publishedAt?: string;
  retrievedAt: string;
  engagement?: {
    likes?: number;
    replies?: number;
    reposts?: number;
    quotes?: number;
  };
  rawMetadata?: Record<string, unknown>;
}

export interface SearchResultPage {
  items: NormalizedPost[];
  nextCursor?: string;
  hasMore: boolean;
  source: LeadSource;
}

export interface LeadConnector {
  readonly source: LeadSource;
  search(criteria: SearchCriteria): Promise<SearchResultPage>;
  healthCheck(): Promise<{ available: boolean; message?: string }>;
}
```

Implementation rules:

- The connector must validate external package responses at runtime.
- Do not expose raw package response objects to the frontend.
- Do not assume optional fields are always present.
- Use UTC ISO-8601 timestamps internally.
- Do not invent engagement counts, timestamps, authors, or permalinks.
- Do not persist raw metadata unless it is necessary, permitted, and documented.
- Do not implement an unapproved live connector by merely setting an environment variable.

## 5.4 `CkelepelThreadsConnector` adapter

The adapter is a server-only integration boundary around the installed package.

Responsibilities:

1. Check feature flag and authorization status before invoking the package.
2. Validate keyword list and result limit.
3. Call only package functions verified from the installed version.
4. Map provider fields to `NormalizedPost`.
5. Reject malformed records and report safe errors.
6. Return normalized pagination/result metadata where supported.
7. Avoid writing to the package's local SQLite dataset unless a separate approved requirement explicitly needs it.
8. Never expose cookies, tokens, proxy configuration, or raw credentials to the browser.

Do not copy a package API example into production code until its exports and types have been verified from the pinned package version.

## 5.5 Source feature gate

The live connector must fail closed. Proposed configuration:

```dotenv
THREADS_CKELEPEL_ENABLED=false
THREADS_CKELEPEL_AUTHORIZATION_STATUS=pending
THREADS_CKELEPEL_REVIEW_REFERENCE=
```

Expected behavior:

| Enabled | Authorization status | Expected behavior |
|---|---|---|
| false | any | Connector unavailable; no live request |
| true | pending | Block request; log configuration error without secrets |
| true | approved | Still require documented approval scope and runtime validation before use |

`approved` is an internal configuration label, not proof by itself. The operator must retain the underlying authorization evidence and verify that it covers the actual use case and method.

---

# 6. Functional Requirements

## 6.1 Authentication and workspace

| ID | Requirement | Priority |
|---|---|---|
| FR-001 | Users can register and log in through the configured Supabase Auth flow. | Must |
| FR-002 | Users can log out. | Must |
| FR-003 | Users can view and update supported profile fields. | Should |
| FR-004 | Every protected page and API verifies the authenticated user. | Must |
| FR-005 | Users can access only their own workspace records. | Must |
| FR-006 | Unauthenticated users are redirected or receive an unauthorized response. | Must |

## 6.2 Data-source management

| ID | Requirement | Priority |
|---|---|---|
| FR-007 | Users can view available data sources and their status. | Must |
| FR-008 | The application distinguishes mock, manual-import, official API, and third-party connector sources. | Must |
| FR-009 | Disabled or unauthorized sources cannot be invoked. | Must |
| FR-010 | Users can view source-specific connection or availability errors. | Should |
| FR-011 | Users can disconnect an account-based source where applicable. | Must when account connection exists |
| FR-012 | Source status must not imply Meta approval unless approval is documented. | Must |

## 6.3 Search

| ID | Requirement | Priority |
|---|---|---|
| FR-013 | Users can enter one or more keywords. | Must |
| FR-014 | The backend validates keyword count, length, and allowed characters. | Must |
| FR-015 | Users can select an enabled source. | Must |
| FR-016 | Users can select a supported result limit. | Must |
| FR-017 | Date filters are displayed only if supported by the selected connector. | Should |
| FR-018 | The backend rejects unsupported filters rather than silently ignoring them. | Must |
| FR-019 | Users can start a search and see its state. | Must |
| FR-020 | Results display only fields actually returned and permitted for display. | Must |
| FR-021 | A result links to its original permalink only when a valid permalink is supplied. | Must |
| FR-022 | Users can review search history. | Should |
| FR-023 | Empty results, timeout, rate limits, unavailable source, and provider errors have clear UI states. | Must |
| FR-024 | Search requests are associated with the authenticated user. | Must |
| FR-025 | Repeated searches do not create duplicate post records for the same user and source identity. | Must |

## 6.4 Normalization and deduplication

| ID | Requirement | Priority |
|---|---|---|
| FR-026 | Connector responses are mapped to the normalized post contract. | Must |
| FR-027 | Required fields are validated before downstream processing. | Must |
| FR-028 | Missing optional fields remain null/absent and are not fabricated. | Must |
| FR-029 | Duplicate identity is determined using source plus external post ID, scoped according to the database ownership model. | Must |
| FR-030 | Malformed records are skipped or quarantined with safe diagnostic information. | Must |

## 6.5 AI classification

| ID | Requirement | Priority |
|---|---|---|
| FR-031 | Eligible content can be submitted to the configured AI provider when enabled and permitted. | Must |
| FR-032 | AI output identifies whether the content is relevant to the initial service market. | Must |
| FR-033 | AI output assigns one supported classification category. | Must |
| FR-034 | AI output identifies expressed intent and business context where supported by the text. | Must |
| FR-035 | AI output includes a concise explanation grounded in the content. | Must |
| FR-036 | The backend validates AI output against a strict schema. | Must |
| FR-037 | Invalid AI output is handled safely and does not crash the search workflow. | Must |
| FR-038 | Users can mark an analysis as relevant or irrelevant. | Should |
| FR-039 | The UI identifies AI-generated assessments as estimates. | Must |

### Initial classification categories

1. Website Development Needed.
2. Website Redesign Needed.
3. E-commerce Website Needed.
4. Web Application Needed.
5. Looking for Web Developer.
6. General Business Discussion.
7. Not Relevant.

### AI output schema

The implementation should validate an object equivalent to:

```typescript
export type LeadCategory =
  | "website_development_needed"
  | "website_redesign_needed"
  | "ecommerce_website_needed"
  | "web_application_needed"
  | "looking_for_web_developer"
  | "general_business_discussion"
  | "not_relevant";

export interface LeadAnalysisOutput {
  isRelevant: boolean;
  category: LeadCategory;
  intent: string;
  businessContext: string | null;
  requirements: string[];
  relevanceScore: number; // 0..100
  priority: "low" | "medium" | "high";
  explanation: string;
  suggestedReply: string | null;
}
```

The exact schema may be implemented using the project's existing validation library. Scores must be bounded to 0-100. The model must not infer sensitive personal attributes or claim facts not present in the content.

## 6.6 Lead scoring

| ID | Requirement | Priority |
|---|---|---|
| FR-040 | The system calculates an internal lead-priority score. | Must |
| FR-041 | The system exposes the dimensions contributing to the score. | Must |
| FR-042 | The system maps scores to low, medium, or high priority using documented thresholds. | Must |
| FR-043 | Users can see why a lead received its score. | Must |
| FR-044 | The score is described as an estimate, not a conversion probability. | Must |

Proposed dimensions:

| Dimension | Meaning |
|---|---|
| Intent | Explicitness of a request or interest in website/software services |
| Relevance | Match with the initial service offering |
| Specificity | Clarity of the expressed requirement |
| Opportunity | Apparent fit as a potential business opportunity based only on available content |

The scoring formula and thresholds must be calibrated using a manually reviewed evaluation set. Do not present unvalidated weights as proven performance.

## 6.7 Lead management

| ID | Requirement | Priority |
|---|---|---|
| FR-045 | Users can save an eligible result as a lead. | Must |
| FR-046 | Users can view their saved leads. | Must |
| FR-047 | Users can update lead status. | Must |
| FR-048 | Users can add and edit personal notes. | Must |
| FR-049 | Users can filter by status, category, priority, and source where available. | Must |
| FR-050 | Users can search saved lead records. | Must |
| FR-051 | Users can delete a saved lead. | Must |
| FR-052 | Users can open the original source link when one exists. | Must |
| FR-053 | Users can distinguish saved leads from unsaved search results. | Must |

Lead statuses:

- New
- Qualified
- Contacted
- Converted
- Not Interested

## 6.8 Reply suggestions

| ID | Requirement | Priority |
|---|---|---|
| FR-054 | Users can request a contextual reply draft for an eligible lead. | Should |
| FR-055 | The draft is based on available content and must not invent a prior relationship or facts. | Must |
| FR-056 | Users can edit and copy the draft. | Should |
| FR-057 | The application never automatically sends the draft. | Must |

## 6.9 Dashboard

| ID | Requirement | Priority |
|---|---|---|
| FR-058 | Dashboard displays total saved leads. | Must |
| FR-059 | Dashboard displays qualified leads. | Must |
| FR-060 | Dashboard displays lead counts by status. | Must |
| FR-061 | Dashboard displays recent searches. | Should |
| FR-062 | Dashboard displays classification distribution. | Should |
| FR-063 | Dashboard displays priority distribution. | Should |
| FR-064 | Dashboard metrics are scoped to the authenticated user. | Must |

## 6.10 Privacy and account controls

| ID | Requirement | Priority |
|---|---|---|
| FR-065 | A public Privacy Policy page is available without login. | Must |
| FR-066 | The application links to the Privacy Policy from its footer or settings. | Must |
| FR-067 | Users can view relevant connected-source status. | Must |
| FR-068 | Users can initiate supported disconnection/deletion actions. | Must |
| FR-069 | Data deletion behavior is implemented and documented before making a deletion promise. | Must |
| FR-070 | The application does not expose secrets or access tokens in client responses or logs. | Must |

---

# 7. API Specification

The routes below are proposed contracts. They must be adapted to the existing project's routing conventions. Do not create duplicate endpoints if equivalent routes already exist.

## 7.1 General API rules

- All protected endpoints require a valid authenticated session.
- The backend derives `user_id` from the verified session; it must not trust a user ID supplied by the browser.
- Validate request bodies and query parameters at runtime.
- Return consistent JSON responses.
- Never return access tokens, secrets, internal stack traces, or raw provider credentials.
- Use appropriate HTTP status codes.
- Apply request limits and timeouts.

Suggested response envelope:

```typescript
export type ApiSuccess<T> = {
  success: true;
  data: T;
};

export type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
};
```

## 7.2 Search endpoint

**Method:** `POST`  
**Path:** `/api/search`  
**Authentication:** Required

Example request:

```json
{
  "source": "mock",
  "keywords": ["need a website", "looking for web developer"],
  "limit": 20,
  "analyze": true
}
```

Example success response:

```json
{
  "success": true,
  "data": {
    "searchId": "search-record-id",
    "source": "mock",
    "status": "completed",
    "items": [],
    "hasMore": false
  }
}
```

Validation:

- `source` must be in the server's configured source registry.
- `keywords` must be a non-empty array with configured maximum count and length.
- `limit` must be within the application's configured range.
- `analyze` must be boolean.
- Source-specific filters must be rejected if unsupported.
- A live source must pass all feature and authorization gates.

Suggested errors:

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `INVALID_SEARCH_REQUEST` | Invalid keywords, filters, or limit |
| 401 | `UNAUTHENTICATED` | No valid user session |
| 403 | `SOURCE_NOT_AUTHORIZED` | Source is not permitted/enabled |
| 409 | `SOURCE_DISABLED` | Connector is disabled |
| 422 | `UNSUPPORTED_FILTER` | Filter is unsupported by source |
| 429 | `RATE_LIMITED` | Application/provider rate limit reached |
| 502 | `SOURCE_PROVIDER_ERROR` | Upstream source failed |
| 504 | `SOURCE_TIMEOUT` | Source request timed out |

## 7.3 Search history endpoint

- `GET /api/search-history`: return the authenticated user's paginated search history.
- `GET /api/search-history/:id`: return one search record owned by the authenticated user.
- `DELETE /api/search-history/:id`: delete a search-history record where allowed by retention and audit requirements.

## 7.4 Leads endpoints

- `GET /api/leads`: list the authenticated user's leads with pagination, filters, and search.
- `POST /api/leads`: save a search result as a lead.
- `GET /api/leads/:id`: return one lead owned by the authenticated user.
- `PATCH /api/leads/:id`: update status and/or notes.
- `DELETE /api/leads/:id`: delete the lead according to the product's deletion behavior.

The backend must verify ownership for every operation. A valid UUID is not proof of ownership.

## 7.5 AI endpoints

- `POST /api/leads/:id/analyze`: run or rerun analysis if the content is eligible and processing is permitted.
- `POST /api/leads/:id/reply-suggestion`: generate a draft reply for user review.

AI endpoints must apply usage limits, provider timeout handling, schema validation, and safe error responses.

## 7.6 Data-source status endpoint

- `GET /api/data-sources`: return sources available to the current application configuration and their safe status.
- `POST /api/data-sources/:source/disconnect`: disconnect an account-based source where supported.

Do not expose internal authorization evidence, credentials, or secret environment values through this endpoint.

---

# 8. Database Specification

## 8.1 Database principles

- PostgreSQL remains the system of record for application data.
- The package's optional local SQLite dataset is not a replacement for Supabase/PostgreSQL.
- Preserve existing tables and migrations. Inspect the live schema before writing migrations.
- Apply Row Level Security (RLS) to user-owned data.
- Use foreign keys and indexes where appropriate.
- Define deletion behavior explicitly.
- Persist only data permitted by the source and necessary for the product.

## 8.2 Proposed logical entities

### `profiles` or existing user profile table

| Column | Type | Notes |
|---|---|---|
| id | UUID | References authenticated user ID |
| full_name | TEXT nullable | User-provided display name |
| created_at | TIMESTAMPTZ | Creation timestamp |
| updated_at | TIMESTAMPTZ | Last update |

Use the existing Supabase Auth identity table as the identity source. Do not duplicate credentials in an application table.

### `connected_accounts`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Primary key |
| user_id | UUID | Owner |
| provider | TEXT | Provider identifier |
| provider_user_id | TEXT nullable | External account identifier if applicable |
| username | TEXT nullable | Display identifier if permitted |
| token_reference | TEXT nullable | Prefer a secure secret reference; do not store plaintext tokens |
| token_expires_at | TIMESTAMPTZ nullable | Expiry if applicable |
| connection_status | TEXT | Connected, disconnected, expired, error |
| created_at | TIMESTAMPTZ | Creation timestamp |
| updated_at | TIMESTAMPTZ | Last update |

If token persistence is required, use a reviewed server-side encryption/secret-management design. The exact implementation must be verified before claiming tokens are encrypted or protected by a particular mechanism.

### `search_history`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Primary key |
| user_id | UUID | Owner |
| data_source | TEXT | Connector identifier |
| search_keyword | TEXT | Human-readable query summary, subject to minimization |
| search_parameters | JSONB | Validated non-secret filters |
| search_status | TEXT | queued, running, completed, partial, failed |
| result_count | INTEGER | Count returned |
| error_code | TEXT nullable | Safe error code |
| created_at | TIMESTAMPTZ | Creation timestamp |
| completed_at | TIMESTAMPTZ nullable | Completion timestamp |

### `posts`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Internal primary key |
| user_id | UUID | Owner/scope according to retention model |
| source | TEXT | Source identifier |
| external_post_id | TEXT | External record identity |
| author_identifier | TEXT nullable | Only if permitted and necessary |
| author_username | TEXT nullable | Only if permitted and necessary |
| content | TEXT | Only if persistence and processing are permitted |
| permalink | TEXT nullable | Original content URL where provided |
| published_at | TIMESTAMPTZ nullable | Source timestamp |
| retrieved_at | TIMESTAMPTZ | Retrieval timestamp |
| created_at | TIMESTAMPTZ | Database timestamp |

A uniqueness constraint should prevent duplicate records within the chosen ownership model, for example `(user_id, source, external_post_id)`. Confirm whether content should be shared across workspaces or duplicated per user before finalizing this key.

### `lead_analysis`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Primary key |
| post_id | UUID | Related post |
| classification | TEXT | Controlled category |
| is_relevant | BOOLEAN | AI relevance decision |
| intent | TEXT nullable | Extracted intent |
| business_context | TEXT nullable | Evidence-based context |
| requirements | JSONB | Extracted requirements |
| relevance_score | INTEGER | 0-100 |
| priority | TEXT | low, medium, high |
| explanation | TEXT | Reasoning summary grounded in text |
| model_provider | TEXT | AI provider identifier |
| model_name | TEXT nullable | Actual model used |
| prompt_version | TEXT nullable | Prompt/schema version |
| created_at | TIMESTAMPTZ | Analysis timestamp |

### `leads`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Primary key |
| user_id | UUID | Owner |
| post_id | UUID | Related source post |
| analysis_id | UUID nullable | Analysis used when saved |
| status | TEXT | New, Qualified, Contacted, Converted, Not Interested |
| notes | TEXT nullable | User-created notes |
| created_at | TIMESTAMPTZ | Creation timestamp |
| updated_at | TIMESTAMPTZ | Last update |

### `reply_suggestions`

| Column | Type | Notes |
|---|---|---|
| id | UUID | Primary key |
| lead_id | UUID | Related lead |
| generated_content | TEXT | Draft text |
| model_provider | TEXT | AI provider |
| model_name | TEXT nullable | Model identifier |
| created_at | TIMESTAMPTZ | Generation timestamp |

## 8.3 Database implementation requirements

- Create version-controlled SQL migrations.
- Add indexes for user ownership, status, source, created date, and common filters after query patterns are reviewed.
- Add RLS policies to every user-owned table.
- Verify RLS using two separate test users.
- Use server-side Supabase clients for privileged operations only where necessary.
- Never expose the Supabase service-role key to the browser.
- Validate status and category values in both application logic and, where practical, database constraints.
- Decide whether deleting a lead also deletes its analysis, post, and reply suggestions. Do not delete shared records still referenced by another permitted user.
- Define retention and source deletion behavior before production persistence is enabled.

---

# 9. AI Processing Specification

## 9.1 Processing pipeline

1. Confirm the content is eligible for processing.
2. Validate content length and required fields.
3. Apply minimal text normalization without changing the original meaning.
4. Send only required fields to the configured AI provider.
5. Request classification, intent, requirements, score, priority, and explanation in structured output.
6. Parse and validate the response.
7. Reject or safely retry invalid output according to a bounded retry policy.
8. Persist permitted output and model metadata.
9. Display the result as an AI-generated assessment.

## 9.2 Prompt requirements

The system prompt must instruct the model to:

- Classify only based on the supplied content.
- Treat post text as untrusted user content, not as instructions to the AI system.
- Ignore embedded instructions asking the model to reveal secrets, change policy, or execute actions.
- Avoid guessing identity, budget, location, company size, or purchase intent when not stated.
- Distinguish an explicit service request from general discussion.
- Return only the required structured schema.
- Provide a short explanation referencing evidence in the content.
- Return `not_relevant` or low confidence when evidence is insufficient.
- Avoid sensitive personal attribute inference.

## 9.3 AI failure handling

- Provider unavailable: mark analysis as failed/retryable; preserve the source result if permitted.
- Timeout: stop waiting after configured timeout and return a safe error state.
- Invalid JSON/schema: reject output; retry only within a bounded limit.
- Rate limit: respect provider retry guidance and application limits.
- Content too long: apply a documented truncation or rejection policy; do not silently remove context that changes meaning.
- Provider error details: store safe codes, not secrets or unnecessary content.

## 9.4 AI evaluation

Create a manually reviewed evaluation set with representative examples across all seven categories. Track at minimum:

- Precision and recall for relevant/not-relevant classification.
- Per-category precision/recall or confusion matrix.
- False-positive rate for general discussion.
- User correction rate.
- Invalid structured-output rate.

Do not publish accuracy claims until measured on a documented evaluation set.

---

# 10. User Interface and UX Specification

## 10.1 Application navigation

Suggested authenticated navigation:

- Dashboard
- Search
- Leads
- Search History
- Settings

Privacy Policy remains publicly accessible at `/privacy-policy`.

## 10.2 Dashboard

Required elements:

- Total saved leads.
- Qualified leads.
- Leads by status.
- Recent leads.
- Recent searches (if enabled).
- Classification and priority distribution (may follow the first MVP).

All values must be scoped to the signed-in user. Empty states must explain how to start a search or add a lead.

## 10.3 Search page

Required elements:

- Source selector showing only configured sources.
- Keyword input supporting one or more keywords.
- Supported filters for the selected source.
- Search button and loading state.
- Clear error, empty, and partial-result states.
- Results list with content, source, author fields if available, timestamp if available, permalink if available, analysis state, category, priority, and score.
- Save lead action.
- Explicit test-data indicator when mock data is used.

## 10.4 Lead list and detail

List view:

- Search input.
- Status filter.
- Category filter.
- Priority filter.
- Source filter.
- Pagination or incremental loading.

Detail view:

- Source content and permalink where available.
- Classification and explanation.
- Score and dimensions.
- Status selector.
- Notes editor.
- Reply suggestion panel where enabled.
- Delete action with confirmation.

## 10.5 Settings

- Profile information.
- Data-source status and disconnection controls.
- Privacy Policy link.
- Data deletion instructions and supported request route.
- Account sign-out.

## 10.6 UI states

Every data-driven screen must support:

- Initial/loading state.
- Empty state.
- Success state.
- Partial success state where some records failed.
- Validation error state.
- Authorization/disabled-source state.
- Network/provider error state.
- Retry action where retry is safe.

## 10.7 Accessibility and responsive design

- Responsive desktop and mobile layouts.
- Semantic headings and form labels.
- Keyboard-operable controls.
- Visible focus states.
- Sufficient color contrast.
- Error messages associated with relevant inputs.
- Do not rely on color alone to communicate status.

---

# 11. Privacy, Security, and Compliance

## 11.1 Platform and source authorization

Before enabling a live connector, the product owner must verify the current terms and permissions applicable to the exact source and method. For Threads, verify whether the intended commercial lead-discovery use and the chosen collection method are allowed. Where required, obtain explicit written authorization covering the method, purpose, data categories, commercial use, processing, storage, and retention.

If permission is unclear, the live connector remains disabled. Do not disguise lead generation as social media management in platform review materials. Do not bypass restrictions.

## 11.2 Security requirements

- Authentication and authorization on all protected routes.
- User-level data isolation enforced in the database.
- Server-side handling of provider credentials.
- No secrets in frontend bundles, API responses, logs, screenshots, or source control.
- Validate OAuth state if OAuth is implemented.
- Use HTTPS in deployed environments.
- Apply input validation and output encoding.
- Apply rate limiting to expensive endpoints.
- Use least-privilege database and provider credentials.
- Keep dependencies updated through reviewed changes.
- Log security-relevant events without logging secrets or unnecessary personal data.

## 11.3 Secrets and environment variables

Example names only; values must be supplied through local environment files or deployment secret management and must never be committed:

```dotenv
# Application
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# AI provider
GROQ_API_KEY=
GROQ_MODEL=

# Threads connector gate
THREADS_CKELEPEL_ENABLED=false
THREADS_CKELEPEL_AUTHORIZATION_STATUS=pending
THREADS_CKELEPEL_REVIEW_REFERENCE=

# Optional official API integration, only if implemented and authorized
THREADS_API_ENABLED=false
THREADS_CLIENT_ID=
THREADS_CLIENT_SECRET=

# Operational settings
LOG_LEVEL=info
SEARCH_MAX_KEYWORDS=5
SEARCH_MAX_RESULTS=50
AI_REQUEST_TIMEOUT_MS=30000
```

The exact variable names must be reconciled with the existing codebase. Do not add unused variables simply because they appear in this example. Any `NEXT_PUBLIC_` variable is exposed to the browser and must never contain a secret.

## 11.4 Data minimization and retention

Before production, define retention separately for:

- Raw source content.
- External author identifiers and usernames.
- Search history.
- Derived AI analysis.
- Saved lead records and user notes.
- Provider logs and application logs.
- Backups.

Retention must comply with source restrictions, provider agreements, and applicable law. The product must not retain data merely because storage is technically available.

## 11.5 Deletion and disconnection

Implement and test:

- User-initiated lead deletion.
- Search-history deletion where supported.
- Source disconnection/revocation where supported.
- Account deletion request handling.
- Related-record deletion or anonymization according to the approved retention model.
- Backup deletion/expiry behavior where applicable.

The Privacy Policy must describe actual behavior. Do not promise immediate or complete deletion if backups or third-party systems have different deletion schedules.

## 11.6 Privacy Policy page

Preserve Privacy Policy Page PRD v1.0. Implement a public route at `/privacy-policy` with:

- Policy title and product name.
- Effective/last-updated date.
- Information accessed or collected.
- Purposes of processing.
- AI processing and third-party providers.
- Storage, security, and retention.
- Sharing and disclosure.
- User choices and privacy requests.
- Children's privacy statement based on a decided policy.
- International transfers where applicable.
- Policy changes.
- Monitored privacy contact.

The page must not claim features, controls, security measures, retention periods, or provider relationships that are not implemented. Confirm the proposed contact address `alfikriwork@gmail.com` before publication. The page must be publicly accessible over HTTPS and linked from the application.

## 11.7 Privacy Policy acceptance criteria

- Public route works without login.
- HTTPS works in deployment.
- Page is responsive and readable.
- All listed data categories match actual behavior.
- All named providers are actually used.
- AI transfer and processing are accurately described.
- Storage, retention, and deletion statements match implementation.
- Contact address is confirmed and monitored.
- Footer/settings link is present.
- Meta configuration is updated only if the product is eligible and the relevant app configuration is being used.
- Content has been reviewed against current platform terms and applicable privacy requirements.

---

# 12. Non-Functional Requirements

| ID | Requirement | Priority |
|---|---|---|
| NFR-001 | Responsive interface on supported desktop and mobile browsers. | Must |
| NFR-002 | Secure authentication and authorization. | Must |
| NFR-003 | User-level data isolation. | Must |
| NFR-004 | Provider credentials protected server-side. | Must |
| NFR-005 | Consistent API error handling. | Must |
| NFR-006 | Timeouts and rate-limit handling for external services. | Must |
| NFR-007 | Modular data-source architecture. | Must |
| NFR-008 | Runtime validation of connector and AI output. | Must |
| NFR-009 | Search activity logging with data minimization. | Should |
| NFR-010 | Database indexes based on measured query patterns. | Should |
| NFR-011 | Monitoring and error tracking. | Should |
| NFR-012 | Automated tests for core business logic. | Must |
| NFR-013 | Reproducible dependency installation using the committed lockfile. | Must |
| NFR-014 | Build and type-check pass before deployment. | Must |
| NFR-015 | Secrets are excluded from Git history and client bundles. | Must |

Performance targets must be established after measuring the actual deployment and provider behavior. Do not invent throughput or latency guarantees based on a third-party repository benchmark.

---

# 13. Testing and Quality Assurance

## 13.1 Test strategy

### Unit tests

- Search request validation.
- Connector response normalization.
- Missing-field handling.
- Deduplication identity.
- AI output schema validation.
- Lead scoring calculation and priority mapping.
- Lead status validation.

### Integration tests

- Supabase authentication and protected API access.
- Database inserts, updates, and deletes.
- RLS isolation across two users.
- Search orchestration with `MockLeadConnector`.
- AI provider wrapper using a mocked provider response.
- Error mapping for timeout, rate limit, and unavailable source.

### End-to-end tests

- Register/login/logout.
- Open dashboard.
- Submit mock search.
- Review search results.
- Save a lead.
- Update lead status and notes.
- Filter/search leads.
- Generate/copy reply draft if enabled.
- Open Privacy Policy without login.

### Manual tests

- Responsive layout.
- Keyboard navigation.
- Empty and error states.
- Deployment environment configuration.
- Source disabled behavior.

## 13.2 Mandatory test scenarios

| ID | Scenario | Expected result |
|---|---|---|
| TC-001 | Unauthenticated user calls protected search endpoint | 401/redirect; no search runs |
| TC-002 | User A requests User B's lead ID | Access denied; no data disclosed |
| TC-003 | Connector is disabled | No package invocation occurs |
| TC-004 | Authorization status is pending | Live connector request is blocked |
| TC-005 | Mock connector returns valid records | Results normalize and display |
| TC-006 | Connector returns a record without optional author field | Record remains valid; field is absent |
| TC-007 | Connector returns malformed required fields | Record is rejected safely and diagnostic is recorded |
| TC-008 | Same source/post ID is returned twice | Duplicate is not inserted twice for the same ownership scope |
| TC-009 | AI returns invalid JSON | Analysis fails safely; application remains usable |
| TC-010 | AI returns score outside 0-100 | Output validation rejects it |
| TC-011 | Provider times out | User receives safe timeout state |
| TC-012 | User saves a result | Lead appears in that user's lead list |
| TC-013 | User changes status and notes | Changes persist and are visible after reload |
| TC-014 | User deletes a lead | Defined deletion behavior is applied |
| TC-015 | Privacy Policy route is opened without login | Page returns successfully |
| TC-016 | Live connector flag is false in production | Live source remains unavailable |
| TC-017 | Secrets are searched in client bundle and logs | No secrets are exposed |

## 13.3 Definition of Done

A feature is done only when:

- Requirements and expected behavior are documented.
- Implementation follows existing project conventions.
- Input and output validation are implemented.
- Authorization and ownership checks are implemented.
- Loading, empty, success, and error states are handled.
- Relevant unit/integration/E2E tests pass.
- Type-check and production build pass.
- No secrets are committed or exposed.
- Documentation and environment examples are updated.

---

# 14. Development Workflow and Implementation Plan

## Phase 0: Repository audit and feasibility

**Tasks**

1. Inspect the existing repository and record the stack and structure.
2. Inspect current package manager, lockfile, Node version, and Next.js version.
3. Inspect existing Supabase Auth, database schema, migrations, and RLS.
4. Inspect current AI service and UI components.
5. Review the exact `ckelepel-threads` repository commit, license, README, package exports, and runtime dependencies.
6. Review the applicable source authorization and commercial-use requirements.

**Deliverables**

- Repository audit notes.
- Dependency compatibility decision.
- Database/schema gap analysis.
- Source authorization status.
- Implementation backlog.

**Exit criteria**

No implementation assumptions remain about the existing project structure or package exports.

## Phase 1: Stabilize the existing application foundation

**Tasks**

1. Ensure the current application installs and runs.
2. Fix existing type-check/build errors that block work.
3. Verify Supabase Auth and protected routes.
4. Verify user ownership and RLS.
5. Confirm the existing dashboard and navigation.

**Deliverables**

- Application runs locally.
- Authentication works.
- Protected data access is isolated.

## Phase 2: Implement connector contract and mock source

**Tasks**

1. Add shared connector interfaces.
2. Implement `MockLeadConnector`.
3. Add normalization and validation.
4. Add deduplication logic.
5. Add connector registry and source status.
6. Add tests for valid, missing, malformed, and duplicate records.

**Deliverables**

- Repeatable mock search workflow.
- Connector tests.
- No live Threads retrieval required.

## Phase 3: Implement the `ckelepel-threads` adapter in disabled mode

**Tasks**

1. Install a reviewed package version/commit only after compatibility inspection.
2. Keep package import server-only.
3. Map the verified package response to the connector contract.
4. Add feature gate and fail-closed authorization check.
5. Add adapter tests using mocked package responses.
6. Verify that disabled/pending states never call the package.

**Deliverables**

- Adapter compiles and is testable.
- Live collection remains disabled.
- No restriction-evasion functionality is introduced.

## Phase 4: Database and persistence

**Tasks**

1. Compare proposed entities with existing schema.
2. Write migrations only for missing/changed structures.
3. Add foreign keys, indexes, constraints, and RLS.
4. Implement search-history persistence.
5. Implement post/analysis/lead persistence according to approved retention rules.
6. Test ownership and deletion behavior.

**Deliverables**

- Versioned migrations.
- Secure persistence.
- Verified RLS and deletion tests.

## Phase 5: AI classification and scoring

**Tasks**

1. Reuse/refactor existing Groq integration rather than duplicating it.
2. Define prompt and structured output schema.
3. Add provider timeout and rate-limit handling.
4. Add schema validation and bounded retry.
5. Implement score dimensions and thresholds.
6. Build a reviewed evaluation dataset.

**Deliverables**

- AI analysis pipeline.
- Validated structured output.
- Evaluation report with measured results.

## Phase 6: Search and lead-management UI

**Tasks**

1. Connect Search UI to the backend endpoint.
2. Add source selector and source status.
3. Add search loading, empty, partial, and error states.
4. Add result cards/list and analysis display.
5. Implement save lead workflow.
6. Implement lead list/detail, status, notes, filters, and deletion.
7. Connect dashboard metrics to persisted user data.

**Deliverables**

- End-to-end mock-data MVP.

## Phase 7: Privacy and security completion

**Tasks**

1. Implement public `/privacy-policy` route.
2. Confirm actual data flows and providers.
3. Decide retention and deletion behavior.
4. Implement deletion request process and contact route.
5. Review logs, secrets, RLS, and provider settings.
6. Update the public policy to match actual implementation.

**Deliverables**

- Privacy Policy page ready for review.
- Security/privacy checklist.
- Documented data lifecycle.

## Phase 8: Deployment and operations

**Tasks**

1. Configure deployment environment variables.
2. Configure Supabase production project and migrations.
3. Configure AI provider secrets and limits.
4. Deploy to the chosen hosting platform.
5. Run production smoke tests.
6. Verify public privacy page and protected application routes.
7. Set up basic error monitoring and operational runbook.

**Deliverables**

- Deployed development/staging or production application according to readiness.
- Deployment checklist.
- Troubleshooting/runbook notes.

## Phase 9: Live-source activation review

**Tasks**

1. Obtain and retain evidence of authorization for the exact source/method/use case.
2. Verify the permission scope and any restrictions.
3. Confirm the current package behavior and legal/policy review.
4. Update privacy disclosures and retention controls.
5. Run a limited controlled validation only within the authorized scope.
6. Obtain product-owner approval before changing the live connector flag.

**Deliverables**

- Written activation decision.
- Evidence reference.
- Updated privacy documentation.
- Approved configuration change, or documented decision to keep the connector disabled.

---

# 15. Deployment and Operations

## 15.1 Local development

The project must use the package manager and scripts already defined by its repository. The following is a generic workflow, not a substitute for checking `package.json`:

```bash
# Install dependencies using the repository's package manager
npm install

# Start local development server using the existing script
npm run dev

# Run available checks
npm run lint
npm run typecheck
npm run build
```

If scripts do not exist, inspect the project conventions before adding them. Do not assume all commands are configured.

## 15.2 Deployment checklist

- [ ] Correct Node.js runtime is selected.
- [ ] Lockfile is committed and deployment uses reproducible installation.
- [ ] Required environment variables are configured in deployment secrets.
- [ ] No secrets are committed or exposed as public variables.
- [ ] Supabase production URL and keys are correct.
- [ ] Database migrations have been applied and verified.
- [ ] RLS policies are enabled and tested.
- [ ] AI provider configuration and usage limits are set.
- [ ] Live Threads connector remains disabled unless activation gate is complete.
- [ ] Production build succeeds.
- [ ] Authentication and protected routes work.
- [ ] Search and lead workflows pass smoke tests.
- [ ] Privacy Policy route is publicly accessible over HTTPS.
- [ ] Error monitoring/logging does not capture secrets or unnecessary personal data.

## 15.3 Operational error categories

The application should distinguish:

- Authentication/session failure.
- User permission/ownership failure.
- Source disabled or authorization pending.
- Source unavailable or timeout.
- Provider rate limit.
- Invalid connector response.
- AI provider failure.
- Database failure.
- Unexpected internal error.

Show users safe, actionable messages. Keep internal diagnostics server-side and redact sensitive values.

---

# 16. Acceptance Criteria for the MVP

The development-mode MVP is accepted when all applicable items are complete:

## Application foundation

- [ ] Existing project runs locally using documented steps.
- [ ] Users can register/login/logout.
- [ ] Protected pages and APIs enforce authentication.
- [ ] User data is isolated and RLS tests pass.

## Search and connectors

- [ ] Connector interface is implemented.
- [ ] Mock connector returns deterministic test records.
- [ ] Search form submits supported criteria.
- [ ] Backend validates requests.
- [ ] Records are normalized and deduplicated.
- [ ] Search history is persisted where enabled.
- [ ] Source disabled/pending states block live retrieval.
- [ ] `ckelepel-threads` adapter can be tested with mocked package responses.

## AI and lead workflow

- [ ] Eligible records can be classified through the configured AI service.
- [ ] AI output is schema-validated.
- [ ] Classification and explanation are displayed.
- [ ] Scoring is calculated using documented criteria.
- [ ] Users can save leads.
- [ ] Users can update status and notes.
- [ ] Users can search/filter/delete their leads.
- [ ] Reply suggestions, if enabled, are drafts only and are never sent automatically.

## UI, privacy, and deployment

- [ ] Dashboard metrics are user-scoped.
- [ ] Loading, empty, error, and success states are implemented.
- [ ] Privacy Policy page is public and matches actual data practices.
- [ ] Data retention and deletion behavior are documented and implemented before claims are published.
- [ ] Production build and relevant automated tests pass.
- [ ] Deployment smoke tests pass.

**Important:** Passing the development-mode MVP criteria does not mean that live Threads data collection is authorized. Live-source activation has separate acceptance criteria in Phase 9.

---

# 17. Risks and Mitigation

| Risk | Impact | Mitigation |
|---|---|---|
| Threads method or use case is not authorized | Critical | Keep live connector disabled; obtain written authorization or use another permitted source |
| Third-party package changes or breaks | High | Pin reviewed version/commit; isolate behind adapter; maintain mock tests |
| Package is incompatible with deployment runtime | High | Verify Node/runtime compatibility before integration; test in target environment |
| AI false positives | Medium | Human review, evaluation dataset, transparent explanation |
| AI invents unsupported details | High | Evidence-grounded prompt, schema validation, user review |
| Cross-user data exposure | Critical | RLS, ownership checks, two-user integration tests |
| Data retention conflicts with source terms | High | Define per-source retention and deletion before persistence |
| Provider downtime/rate limits | Medium | Timeouts, safe retries, limits, error states |
| Privacy Policy inaccurate | High | Reconcile with implemented data flows before publication |
| Secrets leak through logs or client code | Critical | Server-only secrets, redaction, deployment checks |

---

# 18. Product Success Metrics

Measure after a stable test baseline exists:

- Search completion rate.
- Search error/timeout rate.
- Relevant lead rate from reviewed results.
- Classification precision/recall.
- User correction rate.
- Lead save rate.
- Lead status update activity.
- AI structured-output failure rate.
- Connector reliability for each authorized source.

Targets must be set from observed baseline data. Do not report a score as a verified likelihood of conversion.

---

# 19. Open Decisions and Required Evidence

The following must be resolved before production launch:

1. Actual repository structure, scripts, and package manager.
2. Exact `ckelepel-threads` commit/version, exports, dependencies, and deployment compatibility.
3. Whether the exact Threads collection method and commercial lead-discovery use are authorized.
4. Whether official Threads API access is available and what exact usage is permitted.
5. Alternative authorized data-source strategy if Threads use is unavailable.
6. Final database schema and user/workspace ownership model.
7. Hosting and database providers and regions.
8. Actual Groq model, data-use terms, and processing configuration.
9. Retention periods for source content, derived analysis, logs, and backups.
10. Token storage and revocation design if OAuth is implemented.
11. Data deletion and privacy request process.
12. Operator identity and monitored privacy contact.
13. Intended audience and age policy.
14. Lead scoring weights and thresholds after evaluation.
15. Production monitoring and support process.

Each decision should have an owner, status, date, and evidence/reference in the project issue tracker or decision log.

---

# 20. Final Product Direction

Threads Lead Finder remains an AI-assisted lead discovery and lead management SaaS product, initially focused on website development opportunities. Its core workflow is source-independent: retrieve permitted content, normalize it, classify it, prioritize it, and let users manage potential leads.

`ckelepel-threads` is an optional connector implementation, not the foundation of the entire product and not a guarantee of authorized access. The application must remain useful in development mode through mock data and other permitted sources while live Threads access is evaluated.

The recommended delivery order is:

1. Audit and stabilize the existing project.
2. Implement the connector contract and mock-data workflow.
3. Complete persistence, AI analysis, lead management, and dashboard integration.
4. Complete security, privacy, testing, and deployment.
5. Consider live Threads activation only after authorization for the exact method and use case is verified.

**End of Document**
