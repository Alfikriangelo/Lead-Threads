import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import ProductTour from "@/components/ProductTour";
import ThreadField from "@/components/ThreadField";
import { IconArrowRight } from "@/components/app/icons";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import styles from "./landing.module.css";

const TITLE = "Turn Threads posts into your next client";
const DESCRIPTION =
  "Find people asking for websites on Threads, score every lead with AI, and reply from one focused workspace.";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: `${TITLE} | Threads Lead Finder`,
    description: DESCRIPTION,
  },
  twitter: {
    title: `${TITLE} | Threads Lead Finder`,
    description: DESCRIPTION,
  },
};

const steps = [
  {
    title: "Say what you’re looking for",
    body: "Describe your ideal client in everyday English or Indonesian. For example: people asking for a website.",
  },
  {
    title: "Let AI search and score",
    body: "The app turns your goal into focused queries, finds fresh posts on Threads, and scores each one for real intent.",
  },
  {
    title: "Review strong leads",
    body: "Relevant posts become organized leads with context, requirements, and a reply draft you can edit.",
  },
  {
    title: "Reply or run on autopilot",
    body: "Send replies yourself, or let hourly searches find new matches and auto-reply when you turn it on.",
  },
];

const details = [
  {
    term: "Bilingual by default",
    body: "Searches and analysis work naturally in English and Indonesian, so good local posts are not lost in translation.",
  },
  {
    term: "Fresh results, not repeats",
    body: "Each search checks up to 300 candidates and remembers what you’ve seen, so a limit of 50 can still return 50 fresh matches.",
  },
  {
    term: "A pipeline, not a pile",
    body: "Save leads, track status, add notes, and browse every past search in a clean history whenever you need it.",
  },
  {
    term: "Works with your sources",
    body: "Use live Threads search for public posts, or paste a post manually whenever you find one yourself.",
  },
  {
    term: "Private by design",
    body: "Every account has its own workspace, connected tokens are encrypted at rest, and you can delete your workspace data anytime.",
  },
  {
    term: "Feedback that sticks",
    body: "Relevant and Not relevant labels rebuild your preference profile. Hit Retrain now in Settings to apply them instantly.",
  },
];

export default function HomePage() {
  return (
    <div className={`app-product ${styles.page}`} data-page="home">
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link
            href="/"
            className={styles.brand}
            aria-label="Threads Lead Finder, home"
          >
            <BrandMark className={styles.mark} />
            <span>Threads Lead Finder</span>
          </Link>
          <nav className={styles.nav} aria-label="Primary">
            <div className={styles.navLinks}>
              <a href="#how-it-works">How it works</a>
              <a href="#product-tour">Product tour</a>
              <a href="#features">Features</a>
              <Link href="/privacy-policy" prefetch={false}>
                Privacy
              </Link>
            </div>
            <Link href="/login" className={styles.navCta}>
              Open the app
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className={styles.heroSection} aria-labelledby="hero-title">
          <div className={styles.scene} aria-hidden="true">
            <ThreadField />
          </div>
          <div className={styles.scrim} aria-hidden="true" />

          <div className={styles.heroInner}>
            <div className={styles.heroCopy}>
              <p className={styles.eyebrow}>AI lead discovery for Threads</p>
              <h1 id="hero-title" className={styles.title}>
                <span className={styles.titleLine}>
                  <span className={styles.titleLineInner}>Find your next</span>
                </span>
                <span className={styles.titleLine}>
                  <span className={styles.titleLineInner}>
                    client on Threads<span className={styles.dot}>.</span>
                  </span>
                </span>
              </h1>
              <p className={styles.lede}>
                Spot people asking for websites or web apps, score each lead
                with AI, and reply while the conversation is warm.
              </p>
              <div className={styles.actions}>
                <Link href="/login" className={styles.cta}>
                  Open the app
                  <IconArrowRight className={styles.ctaIcon} />
                </Link>
                <a href="#how-it-works" className={styles.ctaGhost}>
                  See how it works
                </a>
              </div>
            </div>

            <div className={styles.heroVisual}>
              <div className={styles.heroFrame}>
                <Image
                  src="/landing/hero-visual.webp"
                  alt="Violet threads carry glass conversation bubbles toward a glowing focal ring."
                  fill
                  preload
                  fetchPriority="high"
                  sizes="(max-width: 960px) 82vw, 460px"
                  className={styles.heroImage}
                />
              </div>
            </div>
          </div>
        </section>

        <section
          className={`${styles.section} ${styles.howSection}`}
          id="how-it-works"
          aria-labelledby="how-title"
        >
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <h2 id="how-title" className={styles.sectionTitle}>
                From scattered posts to a clear next step.
              </h2>
              <p className={styles.sectionLede}>
                Four simple steps. No complex search syntax, no spreadsheets,
                and no refreshing your feed all day.
              </p>
            </div>

            <ol className={styles.steps}>
              {steps.map((step, index) => (
                <li key={step.title} className={styles.step}>
                  <span className={styles.stepMarker} aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <h3 className={styles.stepTitle}>{step.title}</h3>
                  <p className={styles.stepBody}>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <ProductTour />

        <section
          className={`${styles.section} ${styles.featuresSection}`}
          id="features"
          aria-labelledby="features-title"
        >
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <h2 id="features-title" className={styles.sectionTitle}>
                Everything you need to catch the moment.
              </h2>
              <p className={styles.sectionLede}>
                A focused toolkit for finding, understanding, and answering the
                people who are ready to talk.
              </p>
            </div>

            <div className={styles.bento}>
              <article className={`${styles.tile} ${styles.goalTile}`}>
                <div className={`${styles.tileMedia} ${styles.goalMedia}`}>
                  <Image
                    src="/landing/feature-goal.webp"
                    alt="A single point of light fans out into many threads that sort posts into neat rows."
                    fill
                    sizes="(max-width: 1023px) 92vw, 52vw"
                    className={styles.tileImage}
                  />
                </div>
                <div className={styles.tileBody}>
                  <h3 className={styles.tileTitle}>
                    One goal. Many smart searches.
                  </h3>
                  <p className={styles.tileText}>
                    Write what you want to find. The planner expands it into up
                    to ten bilingual queries, rotates fresh phrasings hourly,
                    and keeps only matching posts.
                  </p>
                  <p className={styles.tileMeta}>
                    Up to 10 query variations, English and Indonesian
                  </p>
                </div>
              </article>

              <article className={`${styles.tile} ${styles.aiTile}`}>
                <div className={`${styles.tileMedia} ${styles.aiMedia}`}>
                  <Image
                    src="/landing/feature-ai.webp"
                    alt="A faceted glass prism sorts conversation bubbles into glowing tiers."
                    fill
                    sizes="(max-width: 1023px) 92vw, 40vw"
                    className={styles.tileImage}
                  />
                </div>
                <div className={styles.tileBody}>
                  <h3 className={styles.tileTitle}>AI that reads the intent.</h3>
                  <p className={styles.tileText}>
                    Every post earns a verdict and four scores: intent,
                    relevance, specificity, and opportunity. You always see why
                    a lead is worth your time.
                  </p>
                  <p className={styles.tileMeta}>
                    Clear priority levels, from High to Low
                  </p>
                </div>
              </article>

              <article className={`${styles.tile} ${styles.feedbackTile}`}>
                <div>
                  <h3 className={styles.tileTitle}>
                    It learns what you call a good lead.
                  </h3>
                  <p className={styles.tileText}>
                    Mark analyses as Relevant or Not relevant. The profile
                    rebuilds on schedule, and Retrain now applies your latest
                    taste right away.
                  </p>
                </div>
                <div className={styles.feedbackDemo} aria-hidden="true">
                  <div className={styles.feedbackTrack}>
                    <span className={styles.feedbackThumb} />
                    <span className={styles.feedbackOption}>Relevant</span>
                    <span className={styles.feedbackOption}>Not relevant</span>
                  </div>
                  <p className={styles.feedbackCaption}>
                    Your next search follows the pattern.
                  </p>
                </div>
              </article>

              <article className={`${styles.tile} ${styles.automationTile}`}>
                <div className={styles.tileBody}>
                  <h3 className={styles.tileTitle}>
                    Your search runs every hour.
                  </h3>
                  <p className={styles.tileText}>
                    Set a goal and schedule. It runs hourly with fresh phrasings,
                    saves new relevant leads, and auto-replies only to High
                    priority posts scoring 75 or more, within your per-run
                    limit.
                  </p>
                  <p className={styles.tileMeta}>
                    Score 75+ only, manual approval or auto-send
                  </p>
                </div>
                <div className={`${styles.tileMedia} ${styles.automationMedia}`}>
                  <Image
                    src="/landing/feature-automation.webp"
                    alt="A luminous clock ring sends message cards along a glowing path toward a bright spark."
                    fill
                    sizes="(max-width: 767px) 92vw, (max-width: 1023px) 90vw, 48vw"
                    className={styles.tileImage}
                  />
                </div>
              </article>

              <article className={`${styles.tile} ${styles.replyTile}`}>
                <div className={`${styles.tileMedia} ${styles.replyMedia}`}>
                  <Image
                    src="/landing/feature-reply.webp"
                    alt="Two glass speech bubbles connect through a glowing thread with a bright spark between them."
                    fill
                    sizes="(max-width: 767px) 92vw, (max-width: 1023px) 45vw, 42vw"
                    className={styles.tileImage}
                  />
                </div>
                <div className={styles.tileBody}>
                  <h3 className={styles.tileTitle}>
                    A reply worth sending, ready in seconds.
                  </h3>
                  <p className={styles.tileText}>
                    Get a draft that matches the post’s language and includes
                    your portfolio link once. Edit it, copy it, or send it from
                    your connected Threads account.
                  </p>
                  <p className={styles.tileMeta}>
                    Post language matched, 500 character limit
                  </p>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section
          className={`${styles.section} ${styles.detailsSection}`}
          aria-labelledby="details-title"
        >
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <h2 id="details-title" className={styles.sectionTitle}>
                Useful in the details.
              </h2>
              <p className={styles.sectionLede}>
                The small things that make daily prospecting feel calm instead
                of chaotic.
              </p>
            </div>

            <dl className={styles.detailGrid}>
              {details.map((item) => (
                <div key={item.term} className={styles.detailItem}>
                  <dt>{item.term}</dt>
                  <dd>{item.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className={styles.ctaSection} aria-labelledby="cta-title">
          <div className={styles.ctaGlow} aria-hidden="true" />
          <div className={`${styles.container} ${styles.ctaInner}`}>
            <h2 id="cta-title" className={styles.ctaTitle}>
              Your next client might already be posting.
            </h2>
            <p className={styles.ctaLede}>
              Search Threads with a clear goal, let AI surface the strongest
              leads, and show up with a helpful reply.
            </p>
            <Link href="/login" className={`${styles.cta} ${styles.ctaFinal}`}>
              Open the app
              <IconArrowRight className={styles.ctaIcon} />
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <p>&copy; 2026 Threads Lead Finder</p>
          <div className={styles.footerLinks}>
            <a href={privacyMailto}>{CONTACT_EMAIL}</a>
            <Link href="/privacy-policy" prefetch={false}>
              Privacy Policy
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
