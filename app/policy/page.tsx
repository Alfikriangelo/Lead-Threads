import type { Metadata, Viewport } from "next";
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
import styles from "./policy.module.css";

export const metadata: Metadata = {
  title: { absolute: "Privacy Policy | Threads Lead Finder" },
  description: "Privacy information for Threads Lead Finder.",
  alternates: { canonical: "/policy" },
  openGraph: {
    type: "article",
    url: "/policy",
    siteName: SITE_NAME,
    locale: "en_US",
    title: "Privacy Policy | Threads Lead Finder",
    description: "Privacy information for Threads Lead Finder.",
    modifiedTime: POLICY_LAST_UPDATED,
  },
  twitter: {
    card: "summary",
    title: "Privacy Policy | Threads Lead Finder",
    description: "Privacy information for Threads Lead Finder.",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f4f5f8",
  colorScheme: "light",
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebPage",
  name: "Privacy Policy | Threads Lead Finder",
  description: "Privacy information for Threads Lead Finder.",
  url: `${SITE_URL}/policy`,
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

export default function PolicyPage() {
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
              information we access when you connect a Threads account, how we
              use and store it, when it is shared with other services, and the
              choices you have.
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
                  the keywords you save.
                </li>
                <li>
                  AI features send public post text to Groq to classify posts
                  and extract website requirements.
                </li>
                <li>
                  Workspace data is stored in a managed PostgreSQL database with
                  access controls.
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
                    <strong>Threads account information.</strong> When you
                    connect your account through the Threads OAuth flow, Meta
                    provides your Threads account identifier, username, the
                    profile fields you authorize, and authorization details such
                    as the permissions you granted, access tokens, and token
                    expiry. We do not receive or store your Threads password.
                  </li>
                  <li>
                    <strong>Public Threads content.</strong> Through the Threads
                    API, we retrieve public posts that match your saved search
                    keywords. This includes the post ID, text, permalink,
                    timestamp, username, and other fields we request from the
                    API. We do not access private messages or your contacts.
                  </li>
                  <li>
                    <strong>Application data.</strong> We store the content you
                    create or that the app generates for you: saved search
                    keywords, account settings, lead statuses, AI classification
                    output, lead scores, draft replies, and notes.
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
                    Authenticate you and keep your connected Threads session
                    working.
                  </li>
                  <li>
                    Run keyword searches through the Threads API using the
                    access you have granted.
                  </li>
                  <li>
                    Display, organize, and save the public posts returned by
                    those searches.
                  </li>
                  <li>
                    Classify post content with AI and extract website-development
                    requirements, so you can tell which posts describe a
                    potential project.
                  </li>
                  <li>
                    Generate internal lead scores and draft replies for you to
                    review. Draft replies are suggestions only and are not
                    posted to Threads automatically.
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
                      <p className={styles.providerRole}>Threads API</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Authenticating your Threads
                        account and retrieving public Threads content through
                        the Threads API.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Account
                        identifier, username, granted permissions, access
                        tokens, and the API requests and results needed to run
                        your searches.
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
                        <strong>Purpose.</strong> Classifying public post text
                        and extracting website-development requirements when AI
                        features are used.
                      </p>
                      <p>
                        <strong>Information involved.</strong> The text of the
                        public posts being analyzed and the keywords or
                        instructions needed for the task. We do not send your
                        Threads password, access tokens, or private messages to
                        Groq.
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
                      <h3 className={styles.providerName}>
                        Cloud hosting provider
                      </h3>
                      <p className={styles.providerRole}>Application hosting</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Hosting the application and
                        storing technical logs.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Request data,
                        server logs, IP addresses, and application traffic
                        needed to serve the service.
                      </p>
                      <p>
                        <strong>Handling.</strong> Acts as our service provider
                        and processes information on our behalf under its
                        agreement with us, with security and retention controls
                        set by our configuration.
                      </p>
                    </div>
                  </div>

                  <div className={styles.provider}>
                    <div className={styles.providerHead}>
                      <h3 className={styles.providerName}>
                        Managed PostgreSQL provider
                      </h3>
                      <p className={styles.providerRole}>Database and backups</p>
                    </div>
                    <div className={styles.providerBody}>
                      <p>
                        <strong>Purpose.</strong> Hosting the application
                        database and its backups.
                      </p>
                      <p>
                        <strong>Information involved.</strong> Account
                        information, saved keywords, public post content,
                        classifications, scores, draft replies, and notes that
                        we persist.
                      </p>
                      <p>
                        <strong>Handling.</strong> Acts as our service provider
                        and processes information on our behalf under its
                        agreement with us. Access is limited to authorized
                        personnel and systems.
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
                  We store application data in a managed PostgreSQL database and
                  in the cloud hosting environment that runs Threads Lead
                  Finder. The data we persist includes your Threads account
                  identifier and username, saved keywords, public post content
                  returned by searches, AI classification output, lead scores,
                  draft replies, notes, settings, and, where needed to keep your
                  session connected, OAuth access tokens. We do not store your
                  Threads password.
                </p>

                <h3 className={styles.subheading}>Security</h3>
                <p>
                  We use technical and organizational safeguards appropriate to
                  the sensitivity of the data. These include HTTPS/TLS
                  encryption for data in transit, access controls that limit who
                  can reach production systems, and protected storage for
                  access tokens. No method of transmission or storage is
                  completely secure, so we cannot guarantee absolute security.
                  If we become aware of a breach affecting your personal
                  information, we will take the steps required by applicable
                  law.
                </p>

                <h3 className={styles.subheading}>Retention</h3>
                <p>
                  We keep information only for as long as we need it for the
                  purposes described in this policy:
                </p>
                <dl className={styles.rows}>
                  <div className={styles.row}>
                    <dt>Threads access tokens</dt>
                    <dd>
                      Kept while your account stays connected, until you
                      disconnect or revoke access, or until the token expires
                      and is no longer needed.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Raw public posts</dt>
                    <dd>
                      Kept for up to 90 days after retrieval, unless you save the
                      post as a lead or an active saved search still needs it.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Leads and workspace data</dt>
                    <dd>
                      Lead records, classifications, scores, draft replies,
                      notes, keywords, and settings are kept while your account
                      is connected. After a verified deletion request, they are
                      removed from active systems within 30 days.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Server and security logs</dt>
                    <dd>
                      Kept for up to 30 days, unless a longer period is needed
                      to investigate a security incident or meet a legal
                      obligation.
                    </dd>
                  </div>
                  <div className={styles.row}>
                    <dt>Backups</dt>
                    <dd>
                      Kept on a rolling cycle of up to 35 days. Data deleted
                      from active systems is removed from backups as that cycle
                      turns over.
                    </dd>
                  </div>
                </dl>
                <p>
                  When you disconnect your Threads account, we stop retrieving
                  new data through the API. Disconnecting does not by itself
                  delete data already stored in your workspace. To request
                  deletion, see Section 06.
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
                    <strong>With Meta.</strong> As part of the Threads API
                    interaction needed to authenticate you and retrieve public
                    posts.
                  </li>
                  <li>
                    <strong>With AI providers.</strong> With Groq when AI
                    classification or requirement extraction is used, as
                    described in Section 03.
                  </li>
                  <li>
                    <strong>With infrastructure providers.</strong> With our
                    cloud hosting, managed PostgreSQL, and other providers that
                    run the application on our behalf. They receive only the
                    information necessary for their role and are bound by
                    agreements and settings that require appropriate
                    confidentiality and security.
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
                  You can remove Threads Lead Finder&rsquo;s access at any time
                  through your Threads or Meta account settings for apps and
                  websites. Revoking access stops us from retrieving new data
                  through the Threads API. To delete data that is already
                  stored, send us a privacy request.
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
                  information. We may need to verify that you control the
                  connected Threads account before we act, and we may ask for
                  reasonable details to locate your records. We complete
                  verified deletion requests within the timeframes described in
                  Section 04.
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
              <Link href="/policy">Privacy Policy</Link>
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
