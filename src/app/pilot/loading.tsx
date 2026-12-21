export default function PilotLoading() {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg sm:py-2xl">
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="mx-auto w-full max-w-(--container-prose)"
      >
        <header className="mb-xl border-b border-rule pb-md">
          <p className="text-caption font-medium uppercase tracking-widest text-grey">
            Terroir
          </p>
          <p className="mt-xs font-serif text-heading-sm text-ink">
            Loading your wine workspace…
          </p>
        </header>

        <section
          aria-hidden="true"
          className="space-y-md rounded-card border border-rule bg-surface-raised p-lg"
        >
          <div className="h-5 w-44 rounded-sm bg-wash motion-safe:animate-pulse" />
          <div className="h-4 w-full max-w-md rounded-sm bg-wash motion-safe:animate-pulse" />
          <div className="grid gap-sm pt-xs sm:grid-cols-2">
            <div className="h-20 rounded-lg border border-rule bg-surface p-md">
              <div className="h-4 w-24 rounded-sm bg-wash motion-safe:animate-pulse" />
              <div className="mt-sm h-3 w-36 rounded-sm bg-wash motion-safe:animate-pulse" />
            </div>
            <div className="h-20 rounded-lg border border-rule bg-surface p-md">
              <div className="h-4 w-28 rounded-sm bg-wash motion-safe:animate-pulse" />
              <div className="mt-sm h-3 w-32 rounded-sm bg-wash motion-safe:animate-pulse" />
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
