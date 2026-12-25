"use client";

import { useState } from "react";
import styles from "./FaqAccordion.module.css";

export type FaqItem = {
  term: string;
  body: string;
};

type FaqAccordionProps = {
  title: string;
  lede: string;
  items: readonly FaqItem[];
};

/*
 * FAQ accordion, adapted from Outclass Studio. One item stays open at a time
 * and answers glide open through a grid-row transition.
 */
export default function FaqAccordion({
  title,
  lede,
  items,
}: FaqAccordionProps) {
  const [open, setOpen] = useState(0);

  return (
    <section
      id="details"
      className={styles.section}
      aria-labelledby="details-title"
    >
      <div className={styles.inner}>
        <div className={styles.head}>
          <span className={styles.eyebrow}>Details</span>
          <h2 id="details-title">{title}</h2>
          <p>{lede}</p>
        </div>

        <div className={styles.list}>
          {items.map((item, index) => {
            const isOpen = open === index;
            const questionId = `faq-q-${index}`;
            const answerId = `faq-a-${index}`;
            return (
              <div
                key={item.term}
                className={styles.item}
                data-open={isOpen ? "" : undefined}
              >
                <h3 className={styles.questionWrap}>
                  <button
                    type="button"
                    id={questionId}
                    className={styles.question}
                    aria-expanded={isOpen}
                    aria-controls={answerId}
                    onClick={() => setOpen(isOpen ? -1 : index)}
                  >
                    <span>{item.term}</span>
                    <span className={styles.icon} aria-hidden="true" />
                  </button>
                </h3>
                <div
                  id={answerId}
                  role="region"
                  aria-labelledby={questionId}
                  className={styles.answer}
                >
                  <div className={styles.answerInner}>
                    <p>{item.body}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
