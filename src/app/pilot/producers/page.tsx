import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Producers" };

export default function ProducersPage() {
  return <NotReadyPage title="Producers" />;
}
