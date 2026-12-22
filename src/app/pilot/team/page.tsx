import type { Metadata } from "next";
import { Suspense } from "react";
import { TeamClient } from "./team-client";

export const metadata: Metadata = { title: "Team access" };

export default function TeamPage() {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg">
      <div className="mx-auto max-w-(--container-prose)">
        <h1 className="font-serif text-heading-sm">Team access</h1>
        <p className="mb-lg mt-xs text-control text-ink-soft">Choose who can open your restaurant and what each person can do.</p>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your team…</p>}>
          <TeamClient />
        </Suspense>
      </div>
    </main>
  );
}
