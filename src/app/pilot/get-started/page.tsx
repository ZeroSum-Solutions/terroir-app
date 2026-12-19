import { Suspense } from "react";
import { GetStartedClient } from "./get-started-client";

export const metadata = { title: "Setup guide" };

/** The client owns the single h1: its wording follows the selected workspace. */
export default function GetStartedPage() {
  return (
    <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg">
      <div className="mx-auto max-w-(--container-prose)">
        <Suspense fallback={<><h1 className="mb-lg font-serif text-heading-sm">Setup guide</h1><p role="status" className="text-control text-ink-soft">Loading your workspaces…</p></>}>
          <GetStartedClient />
        </Suspense>
      </div>
    </main>
  );
}
