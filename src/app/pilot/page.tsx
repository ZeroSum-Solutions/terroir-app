import type { Metadata } from "next";
import { PilotClient } from "./pilot-client";

export const metadata: Metadata = { title: "Your wine workspace" };

export default function PilotPage() {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg sm:py-2xl">
      <div className="mx-auto w-full max-w-(--container-prose)">
        <header className="mb-xl border-b border-rule pb-md">
          <p className="text-caption font-medium uppercase tracking-widest text-grey">
            Terroir
          </p>
          <h1 className="mt-xs font-serif text-heading-sm">Your wine workspace</h1>
        </header>
        <PilotClient />
      </div>
    </main>
  );
}
