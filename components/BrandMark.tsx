type BrandMarkProps = {
  className?: string;
};

/**
 * Three rising threads. A simple geometric mark; the accent stroke is driven
 * by --mark-accent so it adapts to the dark and light page themes.
 */
export default function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M7.6 24.6 14.1 7.4"
        stroke="currentColor"
        strokeWidth="2.7"
        strokeLinecap="round"
      />
      <path
        d="M13.9 24.6 20.4 7.4"
        stroke="currentColor"
        strokeOpacity="0.72"
        strokeWidth="2.7"
        strokeLinecap="round"
      />
      <path
        d="M20.2 24.6 26.7 7.4"
        stroke="var(--mark-accent, #a596ff)"
        strokeWidth="2.7"
        strokeLinecap="round"
      />
    </svg>
  );
}
