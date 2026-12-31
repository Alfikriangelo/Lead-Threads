import type { ReactNode } from "react";
import { tableClass, tableWrapClass } from "./ui";

/**
 * Responsive table shell used by every workspace data table. Cards render
 * below the xl breakpoint; the table takes over once columns have room.
 */
export default function DataTable({
  label,
  busy,
  children,
}: {
  label: string;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={tableWrapClass}
      tabIndex={0}
      role="region"
      aria-label={label}
      aria-busy={busy}
    >
      <table className={tableClass}>{children}</table>
    </div>
  );
}
