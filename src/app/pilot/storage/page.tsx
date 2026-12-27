import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Storage" };

export default function StoragePage() {
  return <NotReadyPage title="Storage" />;
}
