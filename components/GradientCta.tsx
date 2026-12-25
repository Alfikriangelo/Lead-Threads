import Image from "next/image";
import Link from "next/link";
import { IconArrowRight } from "@/components/app/icons";
import styles from "./GradientCta.module.css";

const THUMBS = [
  {
    src: "/landing/app-search-plan.png",
    alt: "",
    className: "thumbOne",
  },
  {
    src: "/landing/app-lead-analysis.png",
    alt: "",
    className: "thumbTwo",
  },
  {
    src: "/landing/app-dashboard.png",
    alt: "",
    className: "thumbThree",
  },
  {
    src: "/landing/app-lead-detail.png",
    alt: "",
    className: "thumbFour",
  },
] as const;

/*
 * Gradient CTA banner, adapted from Outclass Studio: a slowly rotating
 * conic border wraps a dark panel, with screenshot thumbnails bobbing in
 * the corners on wider screens.
 */
export default function GradientCta() {
  return (
    <section className={styles.section} aria-labelledby="cta-title">
      <div className={styles.banner}>
        <div className={styles.inner}>
          {THUMBS.map((thumb) => (
            <div
              key={thumb.src}
              className={`${styles.thumb} ${styles[thumb.className]}`}
              aria-hidden="true"
            >
              <Image
                src={thumb.src}
                alt={thumb.alt}
                fill
                unoptimized
                sizes="220px"
                className={styles.thumbImage}
              />
            </div>
          ))}

          <div className={styles.copy}>
            <span className={styles.eyebrow}>Ready when you are</span>
            <h2 id="cta-title">Your next client might already be posting.</h2>
            <p>
              Search Threads with a clear goal, let AI surface the strongest
              leads, and show up with a helpful reply.
            </p>
            <div className={styles.actions}>
              <Link href="/login" className={`${styles.btn} ${styles.primary}`}>
                Open the app
                <IconArrowRight className={styles.btnIcon} />
              </Link>
              <a href="#product-tour" className={`${styles.btn} ${styles.ghost}`}>
                Product tour
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
