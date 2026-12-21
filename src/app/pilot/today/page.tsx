import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { TodayClient } from "./today-client";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && typeof params.venueId === "string"
    ? { businessId: params.businessId, venueId: params.venueId } : undefined;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className="relative mb-lg overflow-hidden rounded-card border border-rule bg-surface p-lg shadow-card sm:p-xl">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-80"
            style={{ background: "var(--t-merlot-glow)" }}
          />
          <div className="relative space-y-xs">
            <p className="inline-flex items-center rounded-pill border border-rule-strong [background:var(--t-btn-glass-bg)] px-sm py-3xs text-caption font-medium uppercase tracking-widest text-ink-soft backdrop-blur-md">
              Operations inbox
            </p>
            <h1 className="font-serif text-ink">Today</h1>
            <p className="max-w-[54ch] text-body-sm text-ink-soft">
              Proposals waiting for a person. Nothing changes stock until you confirm.
            </p>
          </div>
        </header>
        <TodayClient initialScope={initialScope} />
      </div>
    </main>
  );
}
