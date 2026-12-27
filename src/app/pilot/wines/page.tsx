import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Wines" };

export default function WinesPage() {
  return <NotReadyPage title="Wines" />;
}
