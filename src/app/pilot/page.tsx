import type { Metadata } from "next";
import { PilotClient } from "./pilot-client";

export const metadata: Metadata = { title: "Home" };

export default function PilotPage() {
  return (
    <main className="flex min-h-screen flex-col sm:justify-center bg-canvas px-md py-xl text-ink sm:px-lg sm:py-2xl">
      <div className="mx-auto w-full max-w-(--container-prose)">
        <PilotClient />
      </div>
    </main>
  );
}
