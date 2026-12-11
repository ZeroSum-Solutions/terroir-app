import type { Metadata } from "next";
import { DesignPreview } from "./design-preview";

export const metadata: Metadata = { title: "Terroir design preview", robots: { index: false, follow: false } };

export default function DesignPreviewPage() {
  return <main data-theme="dark" className="min-h-screen bg-canvas px-md py-lg font-sans text-ink sm:px-lg sm:py-xl"><DesignPreview /></main>;
}
