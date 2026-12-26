import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Listing" };

export default function ListingPage() {
  return <NotReadyPage title="Listing" />;
}
