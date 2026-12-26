import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Scan a label" };

export default function LabelPage() {
  return <NotReadyPage title="Scan a label" />;
}
