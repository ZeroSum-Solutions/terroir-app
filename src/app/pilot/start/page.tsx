import { Suspense } from "react";
import { StartClient } from "./start-client";

export default function StartPage() {
  return <main className="min-h-screen bg-surface px-md py-xl text-ink sm:px-lg"><div className="mx-auto max-w-(--container-prose)"><h1 className="mb-lg font-serif text-heading-sm">Your way into Terroir</h1><Suspense fallback={<p role="status">Loading your workspaces…</p>}><StartClient /></Suspense></div></main>;
}
