import type { Metadata } from "next";
import { Suspense } from "react";
import { SetupClient } from "./setup-client";

export const metadata: Metadata = { title: "Set up your restaurant" };

export default function SetupPage() {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg">
      <div className="mx-auto max-w-(--container-prose)">
        <h1 className="font-serif text-heading-sm">Set up your restaurant</h1>
        <p className="mb-lg mt-xs text-control text-ink-soft">Three short steps. You can leave and come back; what you saved stays saved.</p>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your setup…</p>}>
          <SetupClient />
        </Suspense>
      </div>
    </main>
  );
}
