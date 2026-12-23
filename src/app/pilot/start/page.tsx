import { Suspense } from "react";
import { StartClient, StartLoading } from "./start-client";

export default function StartPage() {
  return <main className="bg-canvas px-md py-2xl text-ink sm:px-lg"><div className="mx-auto max-w-(--container-prose)"><Suspense fallback={<StartLoading />}><StartClient /></Suspense></div></main>;
}
