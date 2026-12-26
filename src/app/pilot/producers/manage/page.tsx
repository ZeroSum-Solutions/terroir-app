import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Your producer page" };

export default function ManageProducerPage() {
  return <NotReadyPage title="Your producer page" />;
}
