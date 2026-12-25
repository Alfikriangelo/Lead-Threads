import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import BigFooter from "@/components/BigFooter";
import FaqAccordion from "@/components/FaqAccordion";
import GradientCta from "@/components/GradientCta";
import HeroPaths from "@/components/HeroPaths";
import ProductTour from "@/components/ProductTour";
import ScrollRing from "@/components/ScrollRing";
import SiteNav from "@/components/SiteNav";
import SpotlightFeatures from "@/components/SpotlightFeatures";
import StickySteps from "@/components/StickySteps";
import { IconArrowRight } from "@/components/app/icons";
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
    label: "Describe the goal",
    title: "Say what you’re looking for",
    body: "Describe your ideal client in everyday English or Indonesian. For example: people asking for a website.",
    meta: "English or Indonesian goal · no search syntax",
  },
  {
    label: "Search and score",
    title: "Let AI search and score",
    body: "The app turns your goal into focused queries, finds fresh posts on Threads, and scores each one for real intent.",
    meta: "Up to 50 fresh results · four intent scores",
  },
  {
    label: "Review strong leads",
    title: "Review strong leads",
    body: "Relevant posts become organized leads with context, requirements, and a reply draft you can edit.",
    meta: "Context, requirements, and a reply draft together",
  },
  {
    label: "Reply or automate",
    title: "Reply or run on autopilot",
    body: "Send replies yourself, or let hourly searches find new matches and auto-reply when you turn it on.",
    meta: "Hourly schedule · score 75+ only when auto-send is on",
  },
] as const;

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
] as const;

export default function HomePage() {
  return (
    <div className={`app-product ${styles.page}`} data-page="home">
      <SiteNav />

      <main>
        <section className={styles.heroSection} aria-labelledby="hero-title">
          <div className={styles.scene} aria-hidden="true">
            <HeroPaths />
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
              <ul className={styles.heroFacts} aria-label="What the app does">
                <li>Live Threads search</li>
                <li>AI lead scoring</li>
                <li>Reply drafts</li>
              </ul>
            </div>

            <div className={styles.heroVisual}>
              <div className={styles.heroFrame}>
                <Image
                  src="/landing/hero-visual.webp"
                  alt="Violet threads carry glass conversation bubbles toward a glowing focal ring."
                  fill
                  preload
                  fetchPriority="high"
                  sizes="(max-width: 1023px) 82vw, 460px"
                  className={styles.heroImage}
                />
              </div>
            </div>
          </div>
        </section>

        <StickySteps
          title="From scattered posts to a clear next step."
          lede="Four simple steps. No complex search syntax, no spreadsheets, and no refreshing your feed all day."
          steps={steps}
        />

        <ProductTour />

        <SpotlightFeatures />

        <FaqAccordion
          title="Useful in the details."
          lede="The small things that make daily prospecting feel calm instead of chaotic."
          items={details}
        />

        <GradientCta />
      </main>

      <BigFooter />
      <ScrollRing />
    </div>
  );
}
