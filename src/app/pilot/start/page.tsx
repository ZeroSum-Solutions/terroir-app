import { Suspense } from "react";
import { StartClient } from "./start-client";

export default function StartPage() {
  return <main className="bg-canvas px-md py-2xl text-ink sm:px-lg"><div className="mx-auto max-w-(--container-prose)"><Suspense fallback={<p role="status">Loading your workspaces…</p>}><StartClient /></Suspense></div></main>;
}
