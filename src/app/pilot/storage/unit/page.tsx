import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Storage unit" };

export default function StorageUnitPage() {
  return <NotReadyPage title="Storage unit" />;
}
