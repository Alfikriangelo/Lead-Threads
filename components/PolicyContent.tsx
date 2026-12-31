import Link from "next/link";
import type { ReactNode } from "react";
import BrandMark from "@/components/BrandMark";
import { POLICY_SECTIONS } from "@/lib/policy";
import {
  CONTACT_EMAIL,
  POLICY_EFFECTIVE_DATE,
  POLICY_EFFECTIVE_DATE_LABEL,
  POLICY_LAST_UPDATED,
  POLICY_LAST_UPDATED_LABEL,
  POLICY_VERSION,
  SITE_NAME,
  SITE_URL,
  privacyMailto,
} from "@/lib/site";
import styles from "@/app/policy/policy.module.css";

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebPage",
  name: "Privacy Policy | Threads Lead Finder",
  description: "Privacy information for Threads Lead Finder.",
  url: `${SITE_URL}/privacy-policy`,
  datePublished: POLICY_EFFECTIVE_DATE,
  dateModified: POLICY_LAST_UPDATED,
  inLanguage: "en",
  isPartOf: {
    "@type": "WebSite",
    name: SITE_NAME,
    url: SITE_URL,
  },
};

function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      className={styles.link}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function TocLinks() {
  return (
    <ol className={styles.tocList}>
      {POLICY_SECTIONS.map((section, index) => (
        <li key={section.id}>
          <a className={styles.tocLink} href={`#${section.id}`}>
            <span className={styles.tocNum} aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
            </span>
            <span>{section.title}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

export default function PolicyContent() {
  return (
    <div className={styles.page} data-page="policy">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(structuredData).replace(/</g, "\\u003c"),
        }}
      />

      <a className={styles.skipLink} href="#policy-content">
        Skip to policy content
      </a>

      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <Link
            href="/"
            className={styles.brand}
            aria-label="Threads Lead Finder, home"
            prefetch={false}
          >
            <BrandMark className={styles.mark} />
            <span>Threads Lead Finder</span>
          </Link>
          <Link href="/" className={styles.backLink} prefetch={false}>
            Back to home
          </Link>
        </div>
      </header>

      <main className={styles.main} id="policy-content">
        <article className={styles.article}>
          <header className={styles.policyHeader}>
            <p className={styles.product}>Threads Lead Finder</p>
            <h1 className={styles.title}>Privacy Policy</h1>

            <dl className={styles.meta}>
              <div className={styles.metaItem}>
                <dt>Effective date</dt>
                <dd>
                  <time dateTime={POLICY_EFFECTIVE_DATE}>
                    {POLICY_EFFECTIVE_DATE_LABEL}
                  </time>
                </dd>
              </div>
              <div className={styles.metaItem}>
                <dt>Last updated</dt>
                <dd>
                  <time dateTime={POLICY_LAST_UPDATED}>
                    {POLICY_LAST_UPDATED_LABEL}
                  </time>
                </dd>
              </div>
              <div className={styles.metaItem}>
                <dt>Version</dt>
                <dd>{POLICY_VERSION}</dd>
              </div>
            </dl>

            <p className={styles.intro}>
              Threads Lead Finder is an independent lead-discovery tool for
              website-development work. This Privacy Policy explains what
              information we access when you create a workspace account, connect
              a Threads account, or import a post, how we use and store it, when
              it is shared with other services, and the choices you have.
            </p>
            <p className={styles.readNote}>
              You can read this page without logging in. It does not set
              cookies or run analytics.
            </p>

            <aside className={styles.summary} aria-labelledby="summary-title">
              <h2 id="summary-title" className={styles.summaryTitle}>
                The short version
              </h2>
              <ul className={styles.summaryList}>
                <li>
                  We read public Threads posts through the Threads API based on
                  the keywords you search, only after you connect your account
                  and grant access.
                </li>
                <li>
                  AI features send public post text and any text you paste for
                  manual import to Groq to classify posts, score opportunities,
                  and draft reply suggestions.
                </li>
                <li>
                  Accounts, searches, leads, notes, and reply drafts are stored
                  in Supabase (PostgreSQL and authentication), and the
                  application is hosted on Vercel.
                </li>
                <li>
                  You can delete individual search history entries, delete a
                  lead, or delete all workspace data yourself at any time
                  without losing access to your login.
                </li>
                <li>
                  We do not sell your personal information or use it for
                  advertising.
                </li>
              </ul>
            </aside>
          </header>

          <div className={styles.layout}>
            <aside className={styles.tocDesktop}>
              <nav className={styles.toc} aria-label="On this page">
                <p className={styles.tocTitle}>On this page</p>
                <TocLinks />
              </nav>
            </aside>

            <div className={styles.content}>
              <details className={styles.tocMobile}>
                <summary className={styles.tocMobileSummary}>
                  On this page
                </summary>
                <nav aria-label="On this page, mobile">
                  <TocLinks />
                </nav>
              </details>

              {/* 01 - 5.2 Information we access or collect */}
              <section
                id="information-we-collect"
                className={styles.section}
                aria-labelledby="information-we-collect-title"
              >
                <h2
                  id="information-we-collect-title"
                  className={styles.heading}
                >
                  <span className={styles.num} aria-hidden="true">
                    01
                  </span>
                  <span>Information we access or collect</span>
                </h2>
                <p>
                  We access only the information needed to run Threads Lead
                  Finder. The categories are:
                </p>
                <ul className={styles.list}>
                  <li>
                    <strong>Account information.</strong> When you create an
                    account, Supabase Auth processes your email address and
                    password and provides us your account identifier. You also
                    choose a full name for your profile. Passwords are handled
                    by Supabase Auth and are never visible to us. In local demo
                    mode, account records are kept in a local demo database on
                    the demo server instead.
                  </li>
                  <li>
                    <strong>Threads account connection (optional).</strong> If a
                    deployment operator enables the official Meta Threads API
                    connection and you choose to connect an account, Meta
                    provides your Threads account identifier, username, the
                    profile fields you authorize, and authorization details such
                    as the permissions you granted, access tokens, and token
                    expiry. This deployment retrieves public Threads posts
                    through the connector described below, so connecting a
                    Threads account is not required. If the optional Meta
                    Threads API connection is enabled and you choose to connect
                    an account, an encrypted access token is stored as
                    described below; otherwise no Threads access token is
                    stored. We do not receive or store your Threads password.
                  </li>
                  <li>
                    <strong>Public Threads content.</strong> Through the
                    configured Threads source, which is the self-hosted
                    ckelepel-threads connector on this deployment or the
                    official Threads API if an operator enables it, we retrieve
                    public posts that match your search keywords. This includes
                    the post ID, text, permalink, timestamp, username,
                    engagement counts, and other public fields returned by that
                    source. We do not access private messages or your contacts.
                    In local demo or sample mode, search results come from
                    built-in synthetic sample posts instead of live Threads
                    data.
                  </li>
                  <li>
                    <strong>Self-hosted Threads connector.</strong> This
                    deployment uses the ckelepel-threads connector for documented
                    operator-approved live searches. It retrieves public
                    Threads post data only for the keywords you search and does
                    not use your Threads account connection. The retrieved posts
                    are stored and processed the same way as other search
                    results described in this policy.
                  </li>
                  <li>
                    <strong>Manual imports.</strong> If you paste a post
                    yourself, we store the text, optional author handle,
                    optional published date, and optional link you provide. Only
                    import content you are allowed to use, and do not paste
                    private messages or personal data.
                  </li>
                  <li>
                    <strong>Application data.</strong> We store the content you
                    create or that the app generates for you: search keywords
                    and search history, account settings, scheduled automation
                    schedule settings and run summaries, lead statuses, AI
                    classification output, lead scores, reply drafts and sent
                    reply records, feedback on analyses, and notes.
                  </li>
                  <li>
                    <strong>Technical data.</strong> Like most online services,
                    our servers record basic technical information such as IP
                    address, request timestamps, browser or client type, error
                    records, and security events.
                  </li>
                </ul>
                <p>
                  Public posts are visible on Threads, but we still treat the
                  copies kept in your workspace as described in this policy.
                </p>
              </section>

              {/* 02 - 5.3 How we use information */}
              <section
                id="how-we-use-information"
                className={styles.section}
                aria-labelledby="how-we-use-information-title"
              >
                <h2 id="how-we-use-information-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    02
                  </span>
                  <span>How we use information</span>
                </h2>
                <p>
                  Threads Lead Finder is used for prospect discovery and
                  commercial lead generation for website-development services.
                  We use the information described above to:
                </p>
                <ul className={styles.list}>
                  <li>
                    Create and authenticate your account through Supabase Auth,
                    and keep your workspace session working.
                  </li>
                  <li>
                    Run keyword searches through the configured Threads source,
                    which is the self-hosted ckelepel-threads connector on this
                    deployment or the official Threads API if an operator
                    enables it, or through sample or manually imported data when
                    you choose those sources.
                  </li>
                  <li>
                    Display, organize, and save the public posts returned by
                    those searches or pasted through manual import.
                  </li>
                  <li>
                    Classify post content with AI and extract website-development
                    requirements, so you can tell which posts describe a
                    potential project.
                  </li>
                  <li>
                    Generate internal lead scores and draft replies for you to
                    review. Replies are not posted automatically unless you turn
                    on the optional scheduled auto-send in Settings, which
                    publishes replies from your connected Threads account to
                    matching posts found by your saved automation goal. You can also
                    review and edit drafts, copy a
                    draft yourself, or send a draft as a reply through the Meta
                    Threads API only when that optional integration is enabled,
                    your Threads account is connected with publish permission,
                    and you explicitly confirm Send.
                  </li>
                  <li>
                    Remember which analyses you marked as relevant or not
                    relevant so your workspace reflects your own review.
                  </li>
                  <li>
                    Operate, secure, debug, and improve the application,
                    including detecting abuse and fixing errors.
                  </li>
                </ul>
                <p>We do not use your information for advertising.</p>
              </section>

              {/* 03 - 5.4 AI processing and third-party providers */}
              <section
                id="ai-and-providers"
                className={styles.section}
                aria-labelledby="ai-and-providers-title"
              >
                <h2 id="ai-and-providers-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    03
                  </span>
                  <span>AI processing and third-party providers</span>
                </h2>
                <p>
                  We use the providers below to run the service. Each provider
                  receives only the information it needs for its role.
                </p>

                <div className={styles.providerList}>
                  <div className={styles.provider}>
                    <div className={styles.providerHead}>
                      <h3 className={styles.providerName}>
                        Meta Platforms, Inc.
                      </h3>
                      <p className={styles.providerRole}>Threads platform</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Accessing public Threads
                        content through the configured Threads source, which is
                        the self-hosted ckelepel-threads connector on this
                        deployment or the Threads API if an operator enables it,
                        and, only if you connect a Threads account on a
                        deployment that enables it, authenticating your Threads
                        account and publishing a reply to Threads when you
                        explicitly confirm Send in a reply draft or when you turn
                        on the optional scheduled auto-send in Settings.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Public post
                        content and related public fields retrieved for your
                        searches, the requests needed to access Threads, and,
                        only if you connect a Threads account on a deployment
                        that enables it, your account identifier, username,
                        granted permissions, and access tokens. When you send a
                        reply draft or scheduled auto-send publishes a reply, we
                        also send the reply text and target post ID to Meta and
                        receive the published reply ID.
                      </p>
                      <p>
                        <strong>Handling.</strong> Meta processes this
                        information under its own terms and privacy policy. We
                        do not control Meta&rsquo;s retention or use of it. See
                        the{" "}
                        <ExternalLink href="https://www.facebook.com/privacy/policy/">
                          Meta Privacy Policy
                        </ExternalLink>{" "}
                        and{" "}
                        <ExternalLink href="https://developers.facebook.com/terms/">
                          Meta Platform Terms
                        </ExternalLink>
                        .
                      </p>
                    </div>
                  </div>

                  <div className={styles.provider}>
                    <div className={styles.providerHead}>
                      <h3 className={styles.providerName}>Groq, Inc.</h3>
                      <p className={styles.providerRole}>AI classification</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Classifying post text,
                        extracting website-development requirements, scoring
                        opportunities, and drafting reply suggestions when AI
                        features are used.
                      </p>
                      <p>
                        <strong>Information involved.</strong> The text of the
                        posts being analyzed, the author handle and publish time
                        when available, and the instructions needed for the
                        task. This includes posts you paste through manual
                        import. We do not send your email, password, Threads
                        access tokens, or private messages to Groq.
                      </p>
                      <p>
                        <strong>Handling.</strong> Groq processes the submitted
                        text on its own infrastructure and may retain or use it
                        under its own terms and privacy policy. See the{" "}
                        <ExternalLink href="https://groq.com/privacy-policy">
                          Groq Privacy Policy
                        </ExternalLink>
                        .
                      </p>
                    </div>
                  </div>

                  <div className={styles.provider}>
                    <div className={styles.providerHead}>
                      <h3 className={styles.providerName}>Vercel Inc.</h3>
                      <p className={styles.providerRole}>Application hosting</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Hosting and delivering the
                        application, running server-side requests, and keeping
                        technical logs.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Request data,
                        server logs, IP addresses, session cookies needed to
                        keep you signed in, and application traffic needed to
                        serve the service. Your workspace content is processed
                        on Vercel while your requests are handled.
                      </p>
                      <p>
                        <strong>Handling.</strong> Acts as our service provider
                        and processes information on our behalf under its
                        agreement with us, with security and retention controls
                        set by our configuration. See the{" "}
                        <ExternalLink href="https://vercel.com/legal/privacy-policy">
                          Vercel Privacy Policy
                        </ExternalLink>
                        .
                      </p>
                    </div>
                  </div>

                  <div className={styles.provider}>
                    <div className={styles.providerHead}>
                      <h3 className={styles.providerName}>Supabase, Inc.</h3>
                      <p className={styles.providerRole}>
                        Database, authentication, and storage
                      </p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Providing account sign-up and
                        sign-in through Supabase Auth, and hosting the
                        PostgreSQL database and backups that store workspace
                        data.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Account email
                        address, account identifier, full name, encrypted
                        Threads access tokens and connection details, search
                        keywords and history, public post content you paste or
                        retrieve, classifications, scores, feedback, draft
                        replies, and notes that we persist.
                      </p>
                      <p>
                        <strong>Handling.</strong> Acts as our service provider
                        and processes information on our behalf under its
                        agreement with us. Database rows are protected by row
                        level security so each signed-in user can only reach
                        their own records. See the{" "}
                        <ExternalLink href="https://supabase.com/privacy">
                          Supabase Privacy Policy
                        </ExternalLink>
                        .
                      </p>
                    </div>
                  </div>
                </div>
              </section>

              {/* 04 - 5.5 Storage, security, and retention */}
              <section
                id="storage-security-retention"
                className={styles.section}
                aria-labelledby="storage-security-retention-title"
              >
                <h2
                  id="storage-security-retention-title"
                  className={styles.heading}
                >
                  <span className={styles.num} aria-hidden="true">
                    04
                  </span>
                  <span>Storage, security, and retention</span>
                </h2>
                <p>
                  Accounts, searches, and workspace data are stored in Supabase
                  (managed PostgreSQL and authentication), and the application
                  runs on Vercel. The data we persist includes your account
                  email and profile name, search keywords and history, public
                  post content returned by searches or pasted through manual
                  import, AI classification output, lead scores, feedback, lead
                  statuses, draft replies and send status (sent time and
                  Threads reply ID when you send one), and notes. If a deployment
                  enables the optional Threads account connection and you
                  connect an account, we also persist connected account details
                  such as your Threads account identifier and username and
                  encrypted OAuth access tokens. This deployment retrieves
                  public Threads posts through the self-hosted connector, so if
                  you do not connect a Threads account, no Threads access token
                  is stored for your workspace. We do not store your account
                  password or your Threads password. In local demo mode, all of
                  this is kept in a local demo database on the demo server
                  instead of Supabase.
                </p>

                <h3 className={styles.subheading}>Security</h3>
                <p>
                  We use technical and organizational safeguards appropriate to
                  the sensitivity of the data. These include HTTPS/TLS
                  encryption for data in transit, server-side handling of
                  secrets and tokens so they are never exposed to the browser,
                  signed session cookies, database row level security so each
                  signed-in user can only reach their own records, and, when the
                  optional Threads account connection is enabled, encryption of
                  access tokens at rest and verification of the OAuth state
                  parameter on callback. We also limit who can reach production
                  systems. No method of transmission or storage is completely
                  secure, so we cannot guarantee absolute security. If we become
                  aware of a breach affecting your personal information, we
                  will take the steps required by applicable law.
                </p>

                <h3 className={styles.subheading}>Retention</h3>
                <p>
                  We keep information only for as long as we need it for the
                  purposes described in this policy:
                </p>
                <dl className={styles.rows}>
                  <div className={styles.row}>
                    <dt>Account information</dt>
                    <dd>
                      Kept while your account is active. If you ask us to delete
                      your account, we remove your login, profile, and remaining
                      workspace data from active systems within 30 days of
                      verifying the request.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Threads access tokens</dt>
                    <dd>
                      Only if the optional Threads account connection is enabled
                      and you connect an account: encrypted and kept while your
                      account stays connected, until you disconnect in Settings
                      or in your Threads or Meta settings, until the token
                      expires, or until you replace it by reconnecting. If you do
                      not connect a Threads account, no Threads access token is
                      stored.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Posts and analyses</dt>
                    <dd>
                      Posts retrieved by searches or pasted through manual
                      import, along with their analyses and scores, are kept
                      while they support your workspace until you delete your
                      workspace data in Settings or ask us to delete them.
                      Deleting a saved lead does not delete its stored post or
                      analysis.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Leads, notes, and reply drafts</dt>
                    <dd>
                      Saved leads, statuses, notes, feedback, and reply drafts
                      are kept while your account is active until you delete the
                      lead, delete your workspace data, or ask us to delete
                      them. When you send a reply draft through the Meta Threads
                      API, its sent time and Threads reply ID stay with the
                      draft. Deleting a lead removes that lead, its notes, and
                      its reply drafts, while the stored post and analysis
                      remain until you delete workspace data or ask us to delete
                      them.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Search history and settings</dt>
                    <dd>
                      Search keywords, filters, result counts, and status,
                      scheduled automation goal, keywords, and last-run summary,
                      together with your profile name and workspace settings,
                      are kept while your account is active until you delete
                      them. You can delete an individual search history entry on
                      the Search History page, which removes only that entry,
                      or delete all search history with your workspace data.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Server and security logs</dt>
                    <dd>
                      Kept for a limited period set by our hosting configuration
                      unless a longer period is needed to investigate a security
                      incident or meet a legal obligation. We do not write access
                      tokens to logs.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Backups</dt>
                    <dd>
                      Our database provider may keep backups for a limited
                      rolling period set by our plan. Data removed from active
                      systems is removed from backups as those backups expire.
                    </dd>
                  </div>
                </dl>
                <p>
                  You can delete all workspace data yourself at any time in
                  Settings using &ldquo;Delete workspace data&rdquo;. This
                  immediately removes your saved leads, notes, reply drafts,
                  scheduled automation schedule, search history, analyses,
                  imported posts, learning profile, and any optional Threads
                  connection from active systems, while your login stays active. You can also delete individual search history entries
                  on the Search History page, or delete a lead with its notes
                  and reply drafts while its stored post and analysis remain. If
                  the optional Threads account connection is enabled and you
                  disconnect your Threads account, we stop retrieving new data
                  through that connection and delete the stored token, but we
                  keep your existing workspace data until you delete it. For
                  account deletion or other requests, see Section 06.
                </p>
              </section>

              {/* 05 - 5.6 Sharing and disclosure */}
              <section
                id="sharing-and-disclosure"
                className={styles.section}
                aria-labelledby="sharing-and-disclosure-title"
              >
                <h2
                  id="sharing-and-disclosure-title"
                  className={styles.heading}
                >
                  <span className={styles.num} aria-hidden="true">
                    05
                  </span>
                  <span>Sharing and disclosure</span>
                </h2>
                <p>
                  We do not sell your personal information, and we do not share
                  it for cross-context behavioral advertising. We disclose
                  information only in these situations:
                </p>
                <ul className={styles.list}>
                  <li>
                    <strong>With Meta.</strong> As part of accessing public
                    Threads content through the configured Threads source, and,
                    only if the optional Threads account connection is enabled
                    and you connect an account, authenticating you and
                    publishing a reply when you explicitly confirm Send in a
                    reply draft.
                  </li>
                  <li>
                    <strong>With AI providers.</strong> With Groq when post
                    classification, requirement extraction, scoring, or reply
                    drafting is used, as described in Section 03.
                  </li>
                  <li>
                    <strong>With infrastructure providers.</strong> With Vercel
                    for application hosting and delivery, and with Supabase for
                    authentication, PostgreSQL database hosting, and backups.
                    They receive only the information necessary for their role
                    and process it on our behalf under agreements and settings
                    that require appropriate confidentiality and security. Their
                    roles and the information involved are listed in Section 03.
                  </li>
                  <li>
                    <strong>For legal reasons.</strong> If we believe disclosure
                    is required by law, regulation, legal process, or a valid
                    government request; to protect the rights, safety, and
                    security of our users, the public, or Threads Lead Finder;
                    or to detect and prevent fraud or abuse. We may also
                    preserve information when the law requires it.
                  </li>
                  <li>
                    <strong>In a business transfer.</strong> If we are involved
                    in a merger, acquisition, financing, or sale of assets,
                    information may be transferred as part of that transaction,
                    subject to this policy or a successor policy.
                  </li>
                </ul>
                <p>
                  Your saved keywords, lead pipeline, scores, draft replies, and
                  notes are private to your account. We do not make them public
                  or share them with other users.
                </p>
              </section>

              {/* 06 - 5.7 User choices and privacy requests */}
              <section
                id="your-choices"
                className={styles.section}
                aria-labelledby="your-choices-title"
              >
                <h2 id="your-choices-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    06
                  </span>
                  <span>Your choices and privacy requests</span>
                </h2>

                <h3 className={styles.subheading}>Disconnect or revoke access</h3>
                <p>
                  You can disconnect Threads in Settings at any time. We then
                  delete the stored access token and ask Threads to revoke the
                  permission when the API allows it. You can also remove Threads
                  Lead Finder&rsquo;s access through your Threads or Meta account
                  settings for apps and websites. Disconnecting stops us from
                  retrieving new data through the Threads API, but it does not
                  delete data already stored in your workspace. To delete
                  workspace data, use the self-service option below.
                </p>

                <h3 className={styles.subheading}>
                  Delete workspace data in Settings
                </h3>
                <p>
                  In Settings, &ldquo;Delete workspace data&rdquo; immediately
                  removes your saved leads, notes, reply drafts, search history,
                  analyses, imported posts, and Threads connection from active
                  systems. Your login remains active and you can start fresh at
                  any time. No request or waiting period is needed. You can also
                  delete individual search history entries on the Search History
                  page, or delete a single lead with its notes and reply drafts
                  while its stored post and analysis remain.
                </p>

                <h3 className={styles.subheading}>
                  Access, correction, and deletion
                </h3>
                <p>
                  Email{" "}
                  <a className={styles.inlineLink} href={privacyMailto}>
                    {CONTACT_EMAIL}
                  </a>{" "}
                  with the subject line &ldquo;Privacy Request&rdquo; to ask for
                  a copy of the personal information we hold about you, to
                  correct information that is inaccurate, or to delete your
                  account and remaining data. We may need to verify that you
                  control the account before we act, and we may ask for
                  reasonable details to locate your records. We complete
                  verified account deletion requests within the timeframes
                  described in Section 04.
                </p>

                <h3 className={styles.subheading}>Questions and concerns</h3>
                <p>
                  If you have a question about this policy or want to raise a
                  privacy concern, contact us using the details in Section 10.
                </p>
                <p>
                  Depending on where you live, you may also have rights under
                  applicable law, such as the right to object to or restrict
                  certain processing or to lodge a complaint with your local
                  data-protection authority. We will not discriminate against
                  you for exercising your privacy rights.
                </p>
              </section>

              {/* 07 - 5.8 Children's privacy */}
              <section
                id="childrens-privacy"
                className={styles.section}
                aria-labelledby="childrens-privacy-title"
              >
                <h2 id="childrens-privacy-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    07
                  </span>
                  <span>Children&rsquo;s privacy</span>
                </h2>
                <p>
                  Threads Lead Finder is intended for adults aged 18 and over
                  who use it for business or professional purposes. It is not
                  directed to children, and we do not knowingly collect personal
                  information from anyone under 18.
                </p>
                <p>
                  If you believe a child has provided us with personal
                  information, contact us at{" "}
                  <a className={styles.inlineLink} href={privacyMailto}>
                    {CONTACT_EMAIL}
                  </a>{" "}
                  and we will delete it. If we learn that we have collected
                  personal information from a child, we will take reasonable
                  steps to delete it promptly.
                </p>
              </section>

              {/* 08 - 5.9 International transfers */}
              <section
                id="international-transfers"
                className={styles.section}
                aria-labelledby="international-transfers-title"
              >
                <h2 id="international-transfers-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    08
                  </span>
                  <span>International transfers</span>
                </h2>
                <p>
                  Threads Lead Finder and the providers listed in Section 03 may
                  process and store information in countries other than the one
                  where you live, including the United States, where some of
                  these providers operate. Privacy laws in those countries may
                  differ from the laws in your country.
                </p>
                <p>
                  Where required by applicable law, we rely on appropriate
                  safeguards for these transfers, such as standard contractual
                  clauses or equivalent measures, and we limit access to
                  information to people and systems that need it to provide the
                  service. For more detail on how each provider handles
                  international transfers, see the provider links in Section 03.
                </p>
              </section>

              {/* 09 - 5.10 Policy changes */}
              <section
                id="policy-changes"
                className={styles.section}
                aria-labelledby="policy-changes-title"
              >
                <h2 id="policy-changes-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    09
                  </span>
                  <span>Policy changes</span>
                </h2>
                <p>
                  We may update this policy when our practices, services, or
                  legal requirements change. The &ldquo;Last updated&rdquo; date
                  at the top of this page reflects the latest substantive
                  revision, and we change the version number when a revision is
                  material.
                </p>
                <p>
                  If we make a material change, we will notify connected users
                  in the application or publish a clear notice on this page
                  before the change takes effect, where required by law. We do
                  not currently send policy updates by email. The current
                  version is always available on this page.
                </p>
              </section>

              {/* 10 - 5.11 Contact */}
              <section
                id="contact"
                className={styles.section}
                aria-labelledby="contact-title"
              >
                <h2 id="contact-title" className={styles.heading}>
                  <span className={styles.num} aria-hidden="true">
                    10
                  </span>
                  <span>Contact</span>
                </h2>
                <p>
                  Threads Lead Finder is an independent product operated by the
                  Threads Lead Finder team. For privacy questions, access,
                  correction, or deletion requests, or to raise a privacy
                  concern, contact the monitored address below.
                </p>
                <div className={styles.contactCard}>
                  <p className={styles.contactLabel}>Privacy contact</p>
                  <a className={styles.contactEmail} href={privacyMailto}>
                    {CONTACT_EMAIL}
                  </a>
                  <p className={styles.contactHint}>
                    Use the subject line &ldquo;Privacy Request&rdquo; for
                    access, correction, or deletion requests so we can route
                    your message promptly. We aim to reply to every message sent
                    to this address.
                  </p>
                </div>
              </section>
            </div>
          </div>
        </article>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div className={styles.footerTop}>
            <Link
              href="/"
              className={styles.brand}
              aria-label="Threads Lead Finder, home"
              prefetch={false}
            >
              <BrandMark className={styles.mark} />
              <span>Threads Lead Finder</span>
            </Link>
            <nav className={styles.footerNav} aria-label="Footer">
              <Link href="/" prefetch={false}>
                Home
              </Link>
              <Link href="/privacy-policy">Privacy Policy</Link>
              <a href={privacyMailto}>Contact</a>
            </nav>
          </div>
          <p className={styles.footerNote}>
            Threads Lead Finder is an independent product and is not affiliated
            with, endorsed by, or operated by Meta Platforms, Inc. Threads is a
            service and trademark of Meta Platforms, Inc.
          </p>
          <p className={styles.footerCopy}>
            &copy; 2026 Threads Lead Finder. Privacy Policy version{" "}
            {POLICY_VERSION}, last updated {POLICY_LAST_UPDATED_LABEL}.
          </p>
        </div>
      </footer>
    </div>
  );
}
