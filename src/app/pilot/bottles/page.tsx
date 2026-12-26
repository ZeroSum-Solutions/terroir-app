import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Bottle history" };

export default function BottlesPage() {
  return <NotReadyPage title="Bottle history" />;
}
