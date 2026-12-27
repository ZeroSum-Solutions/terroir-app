import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Market" };

export default function MarketPage() {
  return <NotReadyPage title="Market" />;
}
