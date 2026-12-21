import type { Metadata } from "next";
import { PilotClient } from "./pilot-client";

export const metadata: Metadata = { title: "Your wine workspace" };

export default function PilotPage() {
  return (
    <main className="flex min-h-screen flex-col justify-center bg-canvas px-md py-xl text-ink sm:px-lg sm:py-2xl">
      <div className="mx-auto w-full max-w-(--container-prose) space-y-lg">
        <header className="relative overflow-hidden rounded-card border border-rule bg-surface p-lg text-center shadow-card sm:p-xl sm:text-left">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-80"
            style={{ background: "var(--t-merlot-glow)" }}
          />
          <div className="relative space-y-xs">
            <p className="inline-flex items-center rounded-pill border border-rule-strong [background:var(--t-btn-glass-bg)] px-sm py-3xs text-caption font-medium uppercase tracking-widest text-ink-soft backdrop-blur-md">
              Terroir
            </p>
            <h1 className="font-serif text-heading-sm tracking-tight text-ink">Your wine workspace</h1>
          </div>
        </header>
        <PilotClient />
      </div>
    </main>
  );
}
