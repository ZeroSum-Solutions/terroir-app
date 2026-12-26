import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Learn" };

export default function LearnPage() {
  return <NotReadyPage title="Learn" />;
}
