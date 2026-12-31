/** Shared Tailwind class recipes for the product UI. */

export const cardClass =
  "min-w-0 rounded-card border border-line bg-surface shadow-card";

export const cardPad = "p-4 sm:p-5";

export const eyebrowClass =
  "font-mono text-[0.6875rem] font-medium uppercase tracking-[0.16em] text-accent";

export const pageTitleClass =
  "font-display text-[1.6rem] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[1.9rem]";

export const sectionTitleClass =
  "font-display text-base font-semibold leading-snug tracking-[-0.015em] text-ink";

export const labelClass = "mb-1.5 block text-[0.8125rem] font-medium text-ink";

export const hintClass = "mt-1.5 text-xs leading-relaxed text-muted";

export const inputClass =
  "h-11 w-full rounded-control border border-line-strong bg-surface px-3.5 text-sm text-ink shadow-[inset_0_1px_2px_rgba(11,14,34,0.04)] transition-colors placeholder:text-muted/70 hover:border-[#aeb5c8] focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-paper disabled:text-muted";

export const textareaClass =
  "w-full rounded-control border border-line-strong bg-surface px-3.5 py-3 text-sm leading-relaxed text-ink shadow-[inset_0_1px_2px_rgba(11,14,34,0.04)] transition-colors placeholder:text-muted/70 hover:border-[#aeb5c8] focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-paper disabled:text-muted";

export const selectClass = `${inputClass} pr-9`;

export const buttonBase =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control text-sm font-medium leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-60";

export const buttonPrimary = `${buttonBase} h-11 bg-accent px-5 text-white hover:bg-accent-dark`;

export const buttonSecondary = `${buttonBase} h-11 border border-line-strong bg-surface px-5 text-ink hover:border-accent hover:bg-accent-soft`;

export const buttonSmall = `${buttonBase} h-9 border border-line-strong bg-surface px-3.5 text-[0.8125rem] text-ink hover:border-accent hover:bg-accent-soft`;

export const buttonSmallPrimary = `${buttonBase} h-9 bg-accent px-3.5 text-[0.8125rem] text-white hover:bg-accent-dark`;

export const buttonDanger = `${buttonBase} h-11 bg-danger px-5 text-white hover:bg-[#8f1b13]`;

export const buttonDangerSoft = `${buttonBase} h-10 border border-[#f2c6c1] bg-danger-soft px-4 text-[0.8125rem] text-danger hover:bg-[#fbdcd8]`;

export const buttonGhost = `${buttonBase} h-9 px-3 text-body hover:bg-paper hover:text-ink`;

export const badgeBase =
  "inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[0.6875rem] font-medium leading-tight";

export const alertErrorClass =
  "flex items-start gap-2.5 rounded-control border border-[#f2c6c1] bg-danger-soft px-3.5 py-3 text-sm leading-relaxed text-danger";

export const alertSuccessClass =
  "flex items-start gap-2.5 rounded-control border border-[#bfe3d2] bg-positive-soft px-3.5 py-3 text-sm leading-relaxed text-positive";

export const alertWarningClass =
  "flex items-start gap-2.5 rounded-control border border-[#f0d49b] bg-warning-soft px-3.5 py-3 text-sm leading-relaxed text-warning";

export const emptyStateClass =
  "flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line-strong bg-surface/70 px-6 py-10 text-center";

/* Shared data-table recipe: one density, one divider, one hover target. */
export const tableWrapClass =
  "mt-4 hidden overflow-x-auto rounded-card border border-line bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 xl:block";

export const tableClass =
  "w-full table-fixed border-collapse text-left text-sm";

export const tableHeadClass = "border-b border-line bg-paper/60";

export const tableHeadCellClass =
  "px-4 py-2.5 text-left text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted";

export const tableRowClass = "align-top transition-colors hover:bg-paper/50";

export const tableCellClass = "px-4 py-4 align-top";

export const avatarClass =
  "flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold uppercase text-accent-dark";
