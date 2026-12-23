# THREADS LEAD FINDER

## Product Requirements Document (PRD)

**Document Version:** 2.0\
**Date:** 23 December 2026\
**Status:** Draft\
**Product Type:** SaaS Web Application\
**Primary Category:** Lead Discovery & Lead Management\
**Initial Market:** Website Development Services

------------------------------------------------------------------------

## 1. Product Overview

### 1.1 Background

Threads is a social media platform where users share opinions,
experiences, questions, and discussions. Some of these public
conversations may indicate a need for products or professional services,
including website development.

Finding these opportunities manually can be time-consuming because users
need to search for relevant discussions, read individual posts, identify
potential customer needs, and organize prospects.

Threads Lead Finder is proposed as a web-based lead discovery and
management application designed to help users identify, evaluate, and
organize potential business opportunities from relevant Threads
conversations.

The application will integrate with the official Threads API where the
requested access and usage are permitted. It will also maintain an
extensible data-source architecture to support other authorized lead
sources if Threads API access does not support the intended
prospect-discovery workflow.

### 1.2 Product Vision

To build a centralized lead discovery platform that helps users identify
potential business opportunities, understand customer needs, and manage
prospects through an organized, AI-assisted workflow.

### 1.3 Product Objectives

1.  Reduce manual effort in discovering potential customers.
2.  Identify relevant conversations related to website development
    needs.
3.  Analyze and classify potential leads using AI.
4.  Prioritize leads based on relevance and business potential.
5.  Provide a centralized dashboard for lead management.
6.  Help users prepare contextual responses to potential customers.
7.  Support multiple authorized data sources through a modular
    integration architecture.

### 1.4 Target Users

**Primary Users:** - Freelance web developers. - Web development
agencies. - Software development service providers. - Digital service
businesses. - Independent sales and business development professionals.

**Secondary Users:** - Marketing professionals. - Business development
teams. - Lead generation specialists.

------------------------------------------------------------------------

## 2. Product Scope

### 2.1 MVP Scope

The initial MVP will focus on five core capabilities:

1.  User authentication and account management.
2.  Authorized data-source integration.
3.  Keyword-based lead discovery.
4.  AI-assisted lead qualification.
5.  Lead management dashboard.

The Threads API integration will initially operate in
development/testing mode using authorized app users and data available
under the granted access level.

Access to broader public content and any commercial prospecting use case
must be validated against Meta's applicable permissions and policies
before being enabled.

### 2.2 Out of Scope

The initial MVP will not include:

-   Automatic mass messaging or unsolicited replies.
-   Automated engagement manipulation.
-   Unauthorized scraping of Threads content.
-   Access to private Threads messages.
-   Bypassing Threads API restrictions.
-   Automated purchasing of leads.
-   Complex CRM integrations.
-   Multi-platform social media publishing.

------------------------------------------------------------------------

## 3. Technology Stack

The following technology stack is proposed for the MVP.

  -----------------------------------------------------------------------
  Layer                   Technology              Purpose
  ----------------------- ----------------------- -----------------------
  Frontend                Next.js                 Web application and
                                                  dashboard

  Programming Language    TypeScript              Application development

  Styling                 Tailwind CSS            UI development

  Backend                 Next.js API Routes      Business logic and API
                                                  integration

  Database                PostgreSQL              Application data
                                                  storage

  Database Platform       Supabase                Managed PostgreSQL

  AI Provider             Groq API                Text classification and
                                                  analysis

  Authentication          Supabase Auth           Application user
                                                  authentication

  External Integration    Threads API             Authorized Threads
                                                  account and content
                                                  access

  Deployment              Vercel                  Application hosting

  Version Control         GitHub                  Source code management
  -----------------------------------------------------------------------

The AI provider and deployment platform are subject to final technical
and privacy review.

------------------------------------------------------------------------

## 4. System Architecture

### 4.1 High-Level Architecture

The application will follow a modular architecture consisting of the
following components:

**1. Presentation Layer** - Dashboard interface. - Search interface. -
Lead management interface. - Analysis results. - Account settings.

**2. Application Layer** - Authentication management. - Search
orchestration. - Data-source integration. - Lead qualification. - Lead
scoring. - Lead management.

**3. Integration Layer** - Threads OAuth integration. - Threads API
client. - AI provider integration. - Alternative authorized data-source
connectors.

**4. Data Layer** - PostgreSQL database. - User information. -
Authorized account connections. - Search history. - Lead records. -
Analysis results.

### 4.2 Data Flow

1.  User signs in to Threads Lead Finder.
2.  User connects an authorized data source.
3.  User submits search criteria.
4.  Backend validates the request and available permissions.
5.  Backend retrieves data through an authorized integration.
6.  Retrieved content is validated and normalized.
7.  Eligible content is processed by the AI analysis service.
8.  Analysis results are presented in the dashboard.
9.  User reviews and manages potential leads.

### 4.3 Data Source Abstraction

The application must separate lead discovery logic from individual
data-source implementations.

Proposed interface:

-   `ThreadsConnector`
-   `AuthorizedDataConnector`
-   `ManualLeadImportConnector`

Each connector must implement a consistent internal data structure.

This approach allows the application to retain its core functionality if
a particular API permission is unavailable or its usage is restricted.

------------------------------------------------------------------------

## 5. Functional Requirements

### 5.1 Authentication & User Management

**Description:**

Users must be able to create an account and access their personal
workspace.

**Requirements:** - FR-001: Users can register and log in. - FR-002:
Users can log out. - FR-003: Users can manage basic account
information. - FR-004: Each user has an isolated workspace. - FR-005:
Users can manage connected data sources.

### 5.2 Threads Account Integration

**Description:**

The application provides an integration with the official Threads API
for authorized account access.

**Requirements:** - FR-006: Users can initiate Threads OAuth
authorization. - FR-007: The application handles the OAuth authorization
callback. - FR-008: The backend exchanges authorization codes for access
tokens. - FR-009: The application retrieves basic account information
through authorized API endpoints. - FR-010: Users can view their
connected Threads account. - FR-011: Users can disconnect their Threads
account. - FR-012: The application handles token expiration and
authorization errors. - FR-013: The application requests only the
permissions necessary for implemented functionality.

**Important Implementation Constraint:**

Threads API keyword search must be implemented according to the access
level, permissions, available data, and permitted usage granted by Meta.

Development access must not be interpreted as authorization for
unrestricted public prospect discovery.

### 5.3 Keyword Search

**Description:**

Users can define search criteria to discover relevant content from an
authorized data source.

**Requirements:** - FR-014: Users can enter search keywords. - FR-015:
Users can select supported search filters. - FR-016: Users can initiate
a search. - FR-017: The backend validates search parameters. - FR-018:
The application retrieves content only through authorized sources. -
FR-019: Search results display available content information. - FR-020:
Users can view the original content through its available permalink. -
FR-021: Users can view previous search activities. - FR-022: The system
handles empty results, API errors, and rate limits.

**Proposed Search Filters:** - Keyword. - Search date range, if
supported by the source. - Content relevance. - Lead category. -
Analysis status.

The availability of each filter depends on the underlying data source.

### 5.4 AI Lead Classification

**Description:**

The AI service analyzes eligible text content to determine whether it
indicates a potential business opportunity.

**Requirements:** - FR-023: The system can classify eligible content. -
FR-024: The system identifies potential website development
requirements. - FR-025: The system extracts relevant business context. -
FR-026: The system identifies the apparent intent of the content. -
FR-027: The system provides a classification result. - FR-028: The
system provides a short explanation supporting its classification. -
FR-029: Users can review analysis results. - FR-030: Users can mark an
analysis as relevant or irrelevant.

**Initial Classification Categories:**

1.  Website Development Needed.
2.  Website Redesign Needed.
3.  E-commerce Website Needed.
4.  Web Application Needed.
5.  Looking for Web Developer.
6.  General Business Discussion.
7.  Not Relevant.

Classification categories may be adjusted based on evaluation results.

### 5.5 Lead Scoring

**Description:**

The system assigns an internal prioritization score to help users
evaluate potential opportunities.

**Requirements:** - FR-031: The system generates a lead score. - FR-032:
The system identifies the factors contributing to the score. - FR-033:
The system categorizes leads by priority. - FR-034: Users can review the
scoring explanation.

**Proposed Scoring Dimensions:**

  Dimension     Description
  ------------- -------------------------------------------------------
  Intent        Indication of interest in website development
  Relevance     Relationship between the content and offered services
  Specificity   How clearly the business requirement is expressed
  Opportunity   Potential suitability as a business prospect

The scoring mechanism will be developed and calibrated using manually
reviewed examples.

The score is an internal prioritization estimate, not a verified
probability of conversion.

### 5.6 Lead Management

**Description:**

Users can organize and manage qualified leads.

**Requirements:** - FR-035: Users can save eligible leads. - FR-036:
Users can view saved leads. - FR-037: Users can update lead status. -
FR-038: Users can add personal notes. - FR-039: Users can filter
leads. - FR-040: Users can search saved lead records. - FR-041: Users
can delete saved lead records.

**Lead Status:**

-   New
-   Qualified
-   Contacted
-   Converted
-   Not Interested

### 5.7 AI Reply Suggestions

**Description:**

The system generates contextual reply suggestions based on eligible
content.

**Requirements:** - FR-042: Users can request a draft reply. - FR-043:
The AI generates a contextual response. - FR-044: Users can edit the
generated response. - FR-045: Users can copy the response. - FR-046: The
application does not automatically send unsolicited messages.

All responses must remain under user control.

### 5.8 Dashboard & Analytics

**Description:**

The dashboard provides an overview of the user's lead discovery
activities.

**Requirements:** - FR-047: Display total saved leads. - FR-048: Display
qualified leads. - FR-049: Display leads by status. - FR-050: Display
recent search activities. - FR-051: Display lead classification
distribution. - FR-052: Display lead priority distribution.

Analytics must be calculated only from data the application is permitted
to retain and process.

------------------------------------------------------------------------

## 6. User Interface Requirements

### 6.1 Dashboard

The dashboard should contain:

-   Overview statistics.
-   Recent leads.
-   Recent searches.
-   Lead distribution.
-   Quick search access.

### 6.2 Search Page

The search page should contain:

-   Keyword input.
-   Available search filters.
-   Search action.
-   Search result list.
-   Content preview.
-   Analysis status.

### 6.3 Lead Discovery Results

Each result should display available fields such as:

-   Post content.
-   Author username.
-   Original post permalink.
-   Post timestamp.
-   Classification.
-   Lead score.
-   Analysis explanation.

Only fields returned and permitted by the relevant API access should be
displayed.

### 6.4 Lead Management Page

The lead management interface should contain:

-   Lead list.
-   Lead status.
-   Lead priority.
-   Classification category.
-   Notes.
-   Original source reference.

### 6.5 Settings Page

The settings page should contain:

-   User profile.
-   Connected data sources.
-   Threads account connection status.
-   Privacy policy.
-   Data deletion instructions.
-   Account disconnection.

------------------------------------------------------------------------

## 7. Database Design

The initial database will use PostgreSQL.

### 7.1 Proposed Tables

**users** - id - email - full_name - created_at - updated_at

**connected_accounts** - id - user_id - provider - provider_user_id -
username - access_token_encrypted - token_expires_at -
connection_status - created_at - updated_at

**search_history** - id - user_id - data_source - search_keyword -
search_parameters - search_status - created_at

**posts** - id - user_id - source - external_post_id -
author_identifier - content - permalink - published_at - created_at

**lead_analysis** - id - post_id - classification - intent -
relevance_score - opportunity_score - priority - explanation -
model_provider - created_at

**leads** - id - user_id - post_id - analysis_id - status - notes -
created_at - updated_at

**reply_suggestions** - id - lead_id - generated_content -
model_provider - created_at

**Important Database Considerations:**

-   Store only data permitted by the relevant platform policies.
-   Apply appropriate data retention rules.
-   Protect access tokens and sensitive information.
-   Implement user-level data isolation.
-   Define deletion and revocation behavior.
-   Avoid duplicating data unnecessarily.

The proposed schema must be reviewed against actual API data fields and
platform retention requirements before implementation.

------------------------------------------------------------------------

## 8. AI Processing Design

### 8.1 Processing Pipeline

The AI processing pipeline will consist of:

1.  Content validation.
2.  Text preprocessing.
3.  Intent identification.
4.  Lead classification.
5.  Relevance evaluation.
6.  Lead scoring.
7.  Explanation generation.
8.  Structured output validation.

### 8.2 Expected AI Output

The AI service should return structured JSON containing:

-   `is_relevant`
-   `category`
-   `intent`
-   `relevance_score`
-   `priority`
-   `explanation`
-   `suggested_reply`

The actual output schema will be validated during implementation.

### 8.3 AI Processing Constraints

-   AI processing must only use data that may lawfully and contractually
    be processed.
-   Data must not be sent to external AI providers without an
    appropriate privacy and policy assessment.
-   AI output must be treated as an estimate.
-   Users must be able to review and correct classifications.
-   The application must not infer sensitive personal characteristics.

------------------------------------------------------------------------

## 9. Privacy, Security & Compliance

### 9.1 Threads API Compliance

The application must follow the applicable Meta Platform Terms,
Developer Policies, Threads API documentation, and permission-specific
allowed usage.

Before enabling Threads keyword search for lead discovery, the product
owner must verify whether the intended commercial use is permitted.

An App Review approval must never be assumed.

### 9.2 Authentication Security

-   OAuth credentials must be handled server-side.
-   Access tokens must not be exposed in frontend code.
-   Access tokens must be protected at rest.
-   OAuth state validation must be implemented.
-   Token revocation and account disconnection must be supported.

### 9.3 Data Protection

-   Apply authentication and authorization checks.
-   Restrict access to user-specific records.
-   Use HTTPS for deployed services.
-   Avoid logging access tokens.
-   Document data retention periods.
-   Provide a working deletion request process.

### 9.4 Privacy Policy

The public Privacy Policy must accurately describe:

-   Information accessed.
-   Data processing purposes.
-   Threads API integration.
-   AI processing.
-   Third-party providers.
-   Storage and retention.
-   Data deletion.
-   Privacy contact information.

The published policy must reflect actual implementation rather than
planned functionality.

------------------------------------------------------------------------

## 10. Non-Functional Requirements

  ID        Requirement                        Priority
  --------- ---------------------------------- ----------
  NFR-001   Responsive interface               Must
  NFR-002   Secure authentication              Must
  NFR-003   User-level data isolation          Must
  NFR-004   Protected API credentials          Must
  NFR-005   API error handling                 Must
  NFR-006   API rate-limit handling            Must
  NFR-007   Modular data-source architecture   Must
  NFR-008   AI output validation               Must
  NFR-009   Search activity logging            Should
  NFR-010   Scalable database design           Should
  NFR-011   Monitoring and error tracking      Should

------------------------------------------------------------------------

## 11. Development Roadmap

### Phase 0: API Feasibility & Compliance Validation

**Objectives:** - Review Threads API documentation. - Validate
permission requirements. - Evaluate allowed usage for commercial lead
discovery. - Confirm development access. - Identify alternative
authorized data sources.

**Deliverable:** API feasibility assessment and technical implementation
decision.

### Phase 1: Foundation & Authentication

**Objectives:** - Initialize Next.js project. - Configure TypeScript and
Tailwind CSS. - Set up Supabase. - Implement user authentication. -
Configure application environment variables.

**Deliverable:** Initial application foundation.

### Phase 2: Threads API Integration

**Objectives:** - Configure Threads OAuth. - Implement authorization
callback. - Implement token exchange. - Retrieve authorized account
information. - Test available API endpoints. - Handle token expiration
and API errors.

**Deliverable:** Working Threads API integration under available access.

### Phase 3: MVP Dashboard & Search

**Objectives:** - Build dashboard. - Build search interface. - Integrate
authorized data connectors. - Display available search results. -
Implement search history.

**Deliverable:** Functional lead discovery interface using permitted
data sources.

### Phase 4: AI Lead Analysis

**Objectives:** - Integrate Groq API if approved for the intended
processing. - Develop classification prompts. - Implement structured
output. - Develop lead scoring. - Implement AI reply suggestions.

**Deliverable:** AI-assisted lead qualification module.

### Phase 5: Lead Management

**Objectives:** - Implement lead records. - Implement lead status
management. - Implement notes. - Implement filtering and search. -
Implement dashboard analytics.

**Deliverable:** Functional lead management system.

### Phase 6: Deployment & Compliance Review

**Objectives:** - Deploy the application. - Publish Privacy Policy. -
Implement data deletion functionality. - Conduct functional testing. -
Record product demonstrations. - Reassess Meta Advanced Access
eligibility.

**Deliverable:** Deployed MVP and compliance documentation.

------------------------------------------------------------------------

## 12. MVP Acceptance Criteria

The MVP is considered functionally ready when:

-   [ ] Users can register and log in.
-   [ ] Users can connect an authorized data source.
-   [ ] Threads OAuth works for authorized test users.
-   [ ] Basic Threads account information can be retrieved where
    permission allows.
-   [ ] API errors and token expiration are handled.
-   [ ] Users can submit supported search criteria.
-   [ ] Search results can be displayed from an authorized source.
-   [ ] Eligible content can be analyzed by the AI service.
-   [ ] Lead classification is displayed.
-   [ ] Users can save and manage eligible leads.
-   [ ] Users can edit lead status and notes.
-   [ ] Users can review suggested replies.
-   [ ] User data is isolated.
-   [ ] Privacy and deletion workflows are documented and implemented.

**Important:** Functional MVP completion does not imply Meta Advanced
Access approval or authorization to use Threads data for unrestricted
commercial lead generation.

------------------------------------------------------------------------

## 13. Risks & Mitigation

  -----------------------------------------------------------------------
  Risk                    Impact                  Mitigation
  ----------------------- ----------------------- -----------------------
  Threads API access      High                    Validate API
  limitations                                     capabilities before
                                                  development

  Lead-generation use     Critical                Confirm allowed usage
  case not permitted                              and maintain
                                                  alternative data
                                                  sources

  App Review rejection    High                    Submit only an
                                                  implemented and
                                                  eligible use case

  API rate limits         Medium                  Implement rate-limit
                                                  handling and caching
                                                  where permitted

  AI classification       Medium                  Human review and
  inaccuracies                                    evaluation dataset

  Data retention          High                    Implement documented
  violations                                      retention and deletion
                                                  controls

  Third-party AI privacy  High                    Review provider
  concerns                                        data-processing terms
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 14. Future Development

Potential future improvements include:

-   Multiple authorized data-source integrations.
-   Advanced lead qualification.
-   Custom classification categories.
-   Team workspaces.
-   CRM integrations.
-   Lead conversion analytics.
-   Custom AI analysis configuration.
-   Advanced reporting.
-   Role-based access control.

These features are outside the initial MVP scope.

------------------------------------------------------------------------

## 15. Open Decisions

The following decisions must be finalized before full implementation:

1.  Final technology stack confirmation.
2.  Meta API eligibility for the intended lead-generation use case.
3.  Available Threads API permissions and access level.
4.  Alternative authorized data-source strategy.
5.  Hosting and database deployment region.
6.  AI provider and data-processing configuration.
7.  Data retention periods.
8.  Privacy contact and operator identity.
9.  Lead scoring methodology.
10. Initial target market and lead categories.

------------------------------------------------------------------------

## 16. Product Success Metrics

The MVP will be evaluated using:

  Metric                        Purpose
  ----------------------------- -----------------------------------
  Search success rate           Measure successful data retrieval
  Relevant lead rate            Measure classification relevance
  Lead qualification accuracy   Evaluate AI classification
  User correction rate          Identify AI errors
  Lead management activity      Measure product usage
  API integration reliability   Measure technical stability

Targets will be established after initial testing and baseline
measurement.

------------------------------------------------------------------------

## 17. Final Product Direction

Threads Lead Finder aims to become an AI-assisted lead discovery and
management platform for professionals and businesses offering website
development services.

The product will prioritize authorized data access, explainable lead
qualification, user-controlled engagement, and modular integration.

The initial development strategy is to establish a functional MVP,
validate the feasibility of each data source, and expand the platform
only when the relevant API access and data-processing requirements have
been confirmed.

**End of Document**
