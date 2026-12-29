export default function WorkspaceLoading() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading workspace page">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-3">
          <div className="h-3 w-24 animate-pulse rounded-full bg-ink/10" />
          <div className="h-8 w-56 max-w-full animate-pulse rounded-lg bg-ink/10" />
          <div className="h-4 w-80 max-w-full animate-pulse rounded-full bg-ink/5" />
        </div>
        <div className="h-10 w-36 animate-pulse rounded-full bg-ink/5" />
      </div>
      <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-28 animate-pulse rounded-card border border-line bg-surface/70"
          />
        ))}
      </div>
      <div className="mt-6 space-y-3 rounded-card border border-line bg-surface/70 p-5">
        <div className="h-4 w-40 animate-pulse rounded-full bg-ink/10" />
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-14 animate-pulse rounded-xl bg-ink/5"
          />
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
