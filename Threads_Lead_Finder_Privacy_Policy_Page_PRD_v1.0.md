# Threads Lead Finder --- Privacy Policy Page PRD

**Document version:** 1.0\
**Date:** 22 December 2026\
**Status:** Draft --- requires implementation and legal/policy review\
**Product:** Threads Lead Finder

------------------------------------------------------------------------

## 1. Overview

This document defines the requirements for a standalone, publicly
accessible Privacy Policy page for Threads Lead Finder. The page will
explain what information the application accesses, how that information
is processed and stored, which third-party services are involved, and
how a user can exercise privacy-related requests.

The page is intended to be linked from Meta Developer App Review and
from the application itself.

**Important:** The page must describe the actual implemented data
practices. Do not publish statements about encryption, deletion,
retention periods, data sharing, or user rights unless the product
actually supports them. Update this document and the final policy
whenever the implementation changes.

## 2. Goals

-   Provide a clear, accessible explanation of the application's data
    practices.
-   Meet the public URL and accessibility expectations for a Meta App
    Review privacy policy.
-   Explain the application's use of the Threads API and any AI or
    infrastructure providers.
-   Provide a working contact route for privacy questions and deletion
    requests.
-   Keep the policy readable on desktop and mobile.

## 3. Non-goals

-   This page is not a Terms of Service page.
-   This page does not itself create a compliant data-deletion workflow.
-   This page does not guarantee that Meta will approve any permission
    or use case.
-   This page must not imply that Meta endorses or operates Threads Lead
    Finder.
-   This page must not claim that the application's lead-generation use
    case is permitted by Meta unless Meta has confirmed that.

## 4. Users and access

-   **Primary audience:** People whose Threads account is connected to
    the application.
-   **Secondary audience:** Meta App Review reviewers and visitors who
    want to understand the application's privacy practices.
-   **Access:** Public, no login required.
-   **Availability:** HTTPS, globally reachable, not blocked by
    authentication, robots restrictions, or geographic restrictions that
    prevent Meta's reviewers from accessing it.

## 5. Page information architecture

The page must contain the following sections, in this order.

### 5.1 Policy header

Display: - Page title: `Privacy Policy` - Product name:
`Threads Lead Finder` - Effective date / last updated date - A short
introductory statement explaining the policy's purpose

The date must reflect the actual publication or latest substantive
update date.

### 5.2 Information we access or collect

Describe each category that is actually accessed or collected. Potential
categories, subject to implementation verification:

-   **Threads account information:** account identifier, username,
    profile fields, and authorization information returned through the
    Threads OAuth/API flow.
-   **Public Threads content:** post ID, text, permalink, timestamp,
    username, and other fields explicitly requested from the API.
-   **Application data:** saved search keywords, user settings, lead
    status, classification output, and user-created notes.
-   **Technical data:** basic server logs, request timestamps, error
    records, and security events, if collected.

Do not state that private messages, passwords, contacts, or other
information are collected unless the application actually accesses them.

### 5.3 How we use information

Explain only applicable purposes, such as: - Authenticating and
maintaining the connected Threads session. - Performing keyword searches
through the Threads API where the required access is granted. -
Displaying and organizing returned content for the application's user. -
Classifying post content and extracting relevant website-development
requirements. - Generating internal lead scores and draft replies for
user review. - Operating, securing, debugging, and improving the
application.

If the application is used for prospect discovery or commercial lead
generation, describe that purpose accurately. Do not disguise it as
social media account management.

### 5.4 AI processing and third-party providers

List each provider that actually receives or processes data. For every
provider, document: - Provider name. - Purpose. - Categories of
information sent. - Whether the provider may retain or use submitted
data under its own terms. - Link to the provider's privacy policy and
relevant data-processing terms, where applicable.
pa maks
Potential providers to verify before publication: - **Meta Platforms /
Threads API:** authentication and API access. - **Groq:** AI
classification or text analysis, if post text is sent to Groq. -
**Hosting provider:** application hosting and server logs. - **Database
provider:** database hosting and backups, if managed externally.

Do not claim that Groq receives data if the application does not send
data to Groq. Confirm the selected model/provider's current data-use and
retention terms before launch.

### 5.5 Storage, security, and retention

Document: - Where data is stored (for example, PostgreSQL and the actual
hosting region/provider). - Which data categories are persisted. -
Retention periods or the criteria used to determine them. - Backup
retention and deletion behavior. - Security measures that are actually
implemented.

Do not make absolute claims such as "100% secure" or "all data is
encrypted" without implementation evidence. If a retention period has
not yet been decided, it must be decided before publication rather than
replaced with vague or misleading wording.

### 5.6 Sharing and disclosure

Explain whether data is shared with: - Meta, as part of the Threads API
interaction. - AI providers for processing, if applicable. - Hosting,
database, monitoring, or infrastructure providers. - Authorities where
legally required.

State that data is not sold only if that is true in practice. Explain
that service providers should receive only the information necessary for
their role, subject to the applicable agreements and settings.

### 5.7 User choices and privacy requests

Explain how a user can: - Disconnect or revoke the Threads authorization
through the relevant Meta/Threads account settings, where supported. -
Request access, correction, or deletion of personal information held by
the application, where applicable. - Ask questions or raise a privacy
concern.

Provide a monitored contact address and a documented internal process
for verifying and handling requests. Do not promise a response deadline
unless the operator can meet it.

### 5.8 Children's privacy

State the application's intended age audience only after the operator
has decided and implemented an appropriate age policy. Do not invent a
minimum age or claim that the application knowingly collects no
children's data without a basis.

### 5.9 International transfers

If hosting or third-party providers process information outside the
user's country, describe this accurately and identify the relevant
providers or safeguards where required.

### 5.10 Policy changes

Explain that the policy may be updated and that the "Last updated" date
will change when substantive revisions are published. Describe how users
will be notified if the application has a notification mechanism; do not
promise email notifications if none exist.

### 5.11 Contact

Display a monitored privacy contact address.

**Proposed contact for confirmation:** `alfikriwork@gmail.com`

The operator must confirm this address is intended for privacy requests
and is actively monitored before publication.

## 6. Functional requirements

  -----------------------------------------------------------------------
  ID                      Requirement             Priority
  ----------------------- ----------------------- -----------------------
  PP-001                  The page is publicly    Must
                          accessible without      
                          authentication.         

  PP-002                  The page is served over Must
                          HTTPS.                  

  PP-003                  The page displays       Must
                          product name, policy    
                          title, and last-updated 
                          date.                   

  PP-004                  The page explains the   Must
                          actual data categories  
                          accessed and collected. 

  PP-005                  The page explains       Must
                          purposes of processing, 
                          including AI processing 
                          if enabled.             

  PP-006                  The page identifies     Must
                          actual third-party      
                          providers and their     
                          roles.                  

  PP-007                  The page explains       Must
                          storage, retention,     
                          deletion, and security  
                          accurately.             

  PP-008                  The page provides a     Must
                          working privacy contact 
                          route.                  

  PP-009                  The page is responsive  Must
                          and readable on mobile  
                          and desktop.            

  PP-010                  The page includes links Should
                          to relevant provider    
                          privacy policies.       

  PP-011                  The page includes a     Should
                          visible policy version  
                          or last-updated date.   

  PP-012                  The page is linked from Must
                          the application's       
                          footer/settings and     
                          Meta Developer          
                          configuration.          
  -----------------------------------------------------------------------

## 7. UI and UX requirements

-   Use the Threads Lead Finder brand identity.
-   Use a clean, professional, minimal layout.
-   Suggested palette: near-black/navy text, white or very light neutral
    background, purple/blue accent.
-   Use a readable content width (approximately 720--880 px).
-   Use clear heading hierarchy, short paragraphs, and lists.
-   Provide sufficient color contrast and keyboard-visible focus states.
-   Avoid decorative animations that interfere with reading.
-   On mobile, stack content into one column with comfortable spacing.
-   Do not imitate Meta or Threads branding in a way that implies
    official affiliation.

## 8. Suggested technical implementation

-   Implement as a static route, for example: `/privacy-policy`.
-   Use semantic HTML: `main`, `article`, `section`, headings,
    paragraphs, and lists.
-   Add page metadata:
    -   Title: `Privacy Policy | Threads Lead Finder`
    -   Description: `Privacy information for Threads Lead Finder.`
-   Ensure the route returns HTTP 200 without login.
-   Do not require cookies or analytics solely to read the policy.
-   If analytics or cookies are added, update the policy to describe
    them and implement any required consent controls.
-   Add a footer link from the main application.
-   Verify the deployed URL in an incognito browser and with Meta's
    Developer URL Debugger.

## 9. Content and compliance constraints

Before publication, the operator must verify: 1. The exact Threads API
fields and permissions requested. 2. Whether post content and account
identifiers are persisted. 3. Whether post text is sent to Groq or
another AI provider. 4. The actual database and hosting providers and
regions. 5. Data retention, backup, and deletion behavior. 6. Whether
OAuth tokens are stored, where, and how they are protected. 7. Whether
the app has a working data-deletion request process. 8. The actual
commercial lead-discovery purpose and whether it is eligible under
Meta's applicable terms and allowed usage.

A Privacy Policy does not make an otherwise ineligible API use case
eligible. App Review descriptions and the public policy must be
consistent with the actual product.

## 10. Acceptance criteria

The page is ready for publication only when: - \[ \] The public URL
loads successfully without login. - \[ \] HTTPS is valid and the page is
not blocked from Meta crawlers/reviewers. - \[ \] Every data category
listed is actually accessed or collected. - \[ \] Every named
third-party provider is actually used. - \[ \] AI processing and any
onward transfer of post text are accurately described. - \[ \] Retention
and deletion statements match implemented behavior. - \[ \] Privacy
contact email is confirmed and monitored. - \[ \] Mobile and desktop
layouts are readable. - \[ \] The policy is linked in the application. -
\[ \] The policy URL is entered in Meta Developer App settings. - \[ \]
The content has been reviewed against current Meta platform terms and
applicable privacy law.

## 11. Open decisions

These items must be confirmed before writing and publishing the final
public-facing policy:

1.  **Operator identity:** individual operator name or legal business
    name to display.
2.  **Contact email:** confirm `alfikriwork@gmail.com` or provide
    another monitored address.
3.  **Hosting provider and region:** actual deployment provider and
    database location.
4.  **AI provider:** confirm whether Groq receives post text and which
    endpoint/model is used.
5.  **Token storage:** whether Threads access tokens are persisted, and
    the protection method.
6.  **Retention:** exact retention period for raw posts, derived lead
    data, logs, and backups.
7.  **Deletion workflow:** how a user can request deletion and how the
    request is verified and completed.
8.  **Intended audience:** whether the application is restricted to
    adults or has another age policy.

------------------------------------------------------------------------

**End of PRD**
